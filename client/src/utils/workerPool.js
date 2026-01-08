// client/src/utils/workerPool.js

export class WorkerPool {
  /**
   * @param {() => Worker} createWorker - factory that returns a new Worker instance
   * @param {number} size - number of workers in the pool
   */
  constructor(createWorker, size = 4) {
    this.createWorker = createWorker;
    this.size = Math.max(1, size);

    this.workers = [];
    this.idleWorkers = [];
    this.jobQueue = [];
    this.nextJobId = 1;
    this.closed = false;

    for (let i = 0; i < this.size; i++) {
      const worker = this._createManagedWorker();
      this.workers.push(worker);
      this.idleWorkers.push(worker);
    }
  }

  _createManagedWorker() {
    const worker = this.createWorker();
    worker.__busy = false;
    worker.__currentJob = null;

    worker.onmessage = (e) => {
      const job = worker.__currentJob;
      if (!job) return;

      const data = e.data || {};
      if (data && data.type === "error") {
        job.reject(new Error(data.message || "Worker error"));
      } else {
        job.resolve(data);
      }

      worker.__currentJob = null;
      worker.__busy = false;

      if (!this.closed) {
        this.idleWorkers.push(worker);
        this._schedule();
      }
    };

    worker.onerror = (e) => {
      const job = worker.__currentJob;
      if (job) {
        job.reject(new Error(e.message || "Worker crashed"));
      }
      worker.__currentJob = null;
      worker.__busy = false;

      if (!this.closed) {
        // Replace crashed worker
        try {
          worker.terminate();
        } catch (_) {}

        const newWorker = this._createManagedWorker();
        this.workers = this.workers.filter((w) => w !== worker);
        this.workers.push(newWorker);
        this.idleWorkers.push(newWorker);
        this._schedule();
      }
    };

    return worker;
  }

  _schedule() {
    if (this.closed) return;

    while (this.idleWorkers.length && this.jobQueue.length) {
      const worker = this.idleWorkers.shift();
      const job = this.jobQueue.shift();
      if (!worker || !job) return;

      worker.__busy = true;
      worker.__currentJob = job;

      try {
        worker.postMessage(job.payload, job.transferables || []);
      } catch (err) {
        worker.__currentJob = null;
        worker.__busy = false;
        job.reject(err);
        this.idleWorkers.push(worker);
      }
    }
  }

  /**
   * Run a job on the pool.
   * @param {any} payload - data passed to worker.postMessage
   * @param {Transferable[]} [transferables] - optional transfer list
   * @returns {Promise<any>} resolves with worker onmessage data
   */
  runJob(payload, transferables = []) {
    if (this.closed) {
      return Promise.reject(new Error("WorkerPool is closed"));
    }

    return new Promise((resolve, reject) => {
      const job = {
        id: this.nextJobId++,
        payload,
        transferables,
        resolve,
        reject,
      };

      this.jobQueue.push(job);
      this._schedule();
    });
  }

  /**
   * Terminates all workers and clears queued jobs.
   */
  terminate() {
    this.closed = true;
    this.jobQueue.forEach((job) =>
      job.reject(new Error("WorkerPool terminated"))
    );
    this.jobQueue = [];

    this.workers.forEach((w) => {
      try {
        w.terminate();
      } catch (_) {}
    });

    this.workers = [];
    this.idleWorkers = [];
  }
}
