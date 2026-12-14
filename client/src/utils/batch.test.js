import { fileProgress, fileKey } from "./batch";

test("progress crosses files in selection order and excludes manifest bytes", () => {
  const files = [{ size: 100 }, { size: 200 }];
  expect(fileProgress(files, 20, 20)).toEqual([0, 0]);
  expect(fileProgress(files, 70, 20)).toEqual([50, 0]);
  expect(fileProgress(files, 220, 20)).toEqual([100, 50]);
  expect(fileProgress(files, 320, 20)).toEqual([100, 100]);
});
test("zero-byte file is complete on batch confirmation", () => {
  expect(fileProgress([{ size: 0 }], 0, 0, true)).toEqual([100]);
});
test("file identity distinguishes metadata", () => {
  expect(fileKey({name: "a", size: 1})).not.toBe(fileKey({name: "a", size: 2}));
});
