import { encryptBinaryChunk, decryptBinaryChunk } from "./crypto";

/**
 * Dynamically calculates the optimal maximum worker count based on device CPU cores,
 * reported RAM (navigator.deviceMemory), and Data Saver preference.
 */
export function getOptimalWorkerCount(env = typeof navigator !== "undefined" ? navigator : {}) {
  const cores =
    Number.isFinite(env.hardwareConcurrency) && env.hardwareConcurrency > 0
      ? env.hardwareConcurrency
      : 2;
  const memoryGb =
    Number.isFinite(env.deviceMemory) && env.deviceMemory > 0
      ? env.deviceMemory
      : null;
  const saveData = Boolean(env.connection?.saveData);

  if (saveData || (memoryGb !== null && memoryGb <= 1)) {
    return 1;
  }

  let byCpu;
  if (cores <= 2) {
    byCpu = cores; // 1 or 2
  } else if (cores <= 4) {
    byCpu = cores - 1; // 2 or 3 (leaves 1 core for UI + WebRTC)
  } else {
    // High-core devices scale smoothly (leaves headroom for OS/browser/WebRTC)
    byCpu = Math.min(12, Math.max(3, Math.floor(cores * 0.75)));
  }

  // Constrain by RAM if the browser exposes deviceMemory
  if (memoryGb !== null) {
    if (memoryGb <= 2) return Math.min(byCpu, 2);
    if (memoryGb <= 4) return Math.min(byCpu, 4);
    if (memoryGb <= 8) return Math.min(byCpu, 6);
  }

  return Math.max(1, byCpu);
}

function spawnWorker(aesKey, workerUrl) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(workerUrl);
    } catch (err) {
      reject(err);
      return;
    }

    const initTimeout = setTimeout(() => {
      worker.terminate();
      reject(new Error("Worker initialization timed out"));
    }, 3000);

    const onInitMessage = (event) => {
      const data = event.data;
      if (!data) return;
      if (data.type === "ready") {
        clearTimeout(initTimeout);
        worker.removeEventListener("message", onInitMessage);
        worker.removeEventListener("error", onInitError);
        resolve(worker);
      } else if (data.type === "initError") {
        clearTimeout(initTimeout);
        worker.terminate();
        reject(new Error(data.error || "Worker init error"));
      }
    };

    const onInitError = (err) => {
      clearTimeout(initTimeout);
      worker.terminate();
      reject(new Error(err?.message || "Worker failed to load"));
    };

    worker.addEventListener("message", onInitMessage);
    worker.addEventListener("error", onInitError);

    try {
      worker.postMessage({ type: "init", aesKey });
    } catch (err) {
      clearTimeout(initTimeout);
      worker.terminate();
      reject(err);
    }
  });
}

/**
 * Creates an adaptive parallel Web Worker pool for AES-256-GCM chunk crypto.
 * Starts lean and dynamically scales up under queue pressure up to the device's
 * hardware limit, or scales down/falls back cleanly on constrained devices.
 */
export async function createCryptoWorkerPool(aesKey, requestedMaxSize) {
  const maxWorkers = Math.max(1, requestedMaxSize || getOptimalWorkerCount());
  const initialWorkers = Math.min(2, maxWorkers);

  if (typeof Worker === "undefined") {
    return createMainThreadFallbackPool(aesKey);
  }

  const workerUrl = `${process.env.PUBLIC_URL || ""}/crypto.worker.js`;
  let terminated = false;
  let nextTaskId = 1;
  let scalingUp = false;
  let scaleBlocked = false;
  const pending = new Map();
  const queue = [];
  const slots = [];

  function attachSlotHandlers(slot) {
    slot.worker.onmessage = (event) => {
      const { id, ok, buffer, error } = event.data || {};
      if (!id) return;
      const entry = pending.get(id);
      if (!entry) return;

      pending.delete(id);
      slot.activeCount = Math.max(0, slot.activeCount - 1);

      if (ok) {
        entry.resolve(buffer);
      } else {
        entry.reject(new Error(error || "Worker crypto failed"));
      }
      dispatchNext();
    };

    slot.worker.onerror = (err) => {
      const msg = err?.message || "Worker runtime error";
      slot.dead = true;
      slot.activeCount = 0;
      // Reduce cap when a worker crashes so we don't thrash constrained devices
      scaleBlocked = true;
      try {
        slot.worker.terminate();
      } catch {
        // Ignore
      }
      for (const [id, entry] of pending.entries()) {
        if (entry.slot === slot) {
          pending.delete(id);
          entry.reject(new Error(msg));
        }
      }
      dispatchNext();
    };
  }

  try {
    const spawned = await Promise.all(
      Array.from({ length: initialWorkers }, () => spawnWorker(aesKey, workerUrl))
    );
    for (const worker of spawned) {
      const slot = { worker, activeCount: 0, dead: false };
      attachSlotHandlers(slot);
      slots.push(slot);
    }
  } catch (err) {
    slots.forEach((s) => s.worker.terminate());
    console.warn("Falling back to main-thread crypto:", err.message);
    return createMainThreadFallbackPool(aesKey);
  }

  async function maybeScaleUp(aliveCount) {
    if (
      terminated ||
      scalingUp ||
      scaleBlocked ||
      aliveCount >= maxWorkers ||
      queue.length < aliveCount
    ) {
      return;
    }

    scalingUp = true;
    try {
      const worker = await spawnWorker(aesKey, workerUrl);
      if (terminated) {
        worker.terminate();
        return;
      }
      const slot = { worker, activeCount: 0, dead: false };
      attachSlotHandlers(slot);
      slots.push(slot);
      dispatchNext();
    } catch {
      scaleBlocked = true;
    } finally {
      scalingUp = false;
    }
  }

  function dispatchNext() {
    if (terminated || queue.length === 0) return;

    const aliveSlots = slots.filter((s) => !s.dead);
    if (aliveSlots.length === 0) {
      while (queue.length > 0) {
        const job = queue.shift();
        job.reject(new Error("All crypto workers terminated unexpectedly"));
      }
      return;
    }

    while (queue.length > 0) {
      let bestSlot = aliveSlots[0];
      for (let i = 1; i < aliveSlots.length; i++) {
        if (aliveSlots[i].activeCount < bestSlot.activeCount) {
          bestSlot = aliveSlots[i];
        }
      }

      if (bestSlot.activeCount >= 2) {
        maybeScaleUp(aliveSlots.length);
        return;
      }

      const job = queue.shift();
      bestSlot.activeCount++;
      job.slot = bestSlot;
      pending.set(job.id, job);

      try {
        bestSlot.worker.postMessage(
          { id: job.id, type: job.type, buffer: job.buffer },
          [job.buffer]
        );
      } catch (err) {
        bestSlot.activeCount = Math.max(0, bestSlot.activeCount - 1);
        pending.delete(job.id);
        job.reject(err);
      }
    }
  }

  function run(type, buffer) {
    if (terminated) {
      return Promise.reject(new Error("Crypto worker pool terminated"));
    }
    return new Promise((resolve, reject) => {
      const id = nextTaskId++;
      queue.push({ id, type, buffer, resolve, reject, slot: null });
      dispatchNext();
    });
  }

  return {
    get size() {
      return maxWorkers;
    },
    get activeWorkerCount() {
      return slots.filter((s) => !s.dead).length;
    },
    isParallel: true,
    encrypt: (buffer) => run("encrypt", buffer),
    decrypt: async (buffer) => {
      const plainBuf = await run("decrypt", buffer);
      return new Uint8Array(plainBuf);
    },
    terminate: () => {
      if (terminated) return;
      terminated = true;
      while (queue.length > 0) {
        const job = queue.shift();
        job.reject(new Error("Transfer cancelled"));
      }
      for (const entry of pending.values()) {
        entry.reject(new Error("Transfer cancelled"));
      }
      pending.clear();
      slots.forEach((slot) => slot.worker.terminate());
    },
  };
}

function createMainThreadFallbackPool(aesKey) {
  let terminated = false;
  return {
    size: 1,
    activeWorkerCount: 1,
    isParallel: false,
    encrypt: async (buffer) => {
      if (terminated) throw new Error("Crypto pool terminated");
      return encryptBinaryChunk(aesKey, buffer);
    },
    decrypt: async (buffer) => {
      if (terminated) throw new Error("Crypto pool terminated");
      return decryptBinaryChunk(aesKey, buffer);
    },
    terminate: () => {
      terminated = true;
    },
  };
}
