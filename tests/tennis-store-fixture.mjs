// Browser-only contract double. Separate file bytes and JSON versions survive a page reload.
export function openWorkspace(name, onStatus) {
  if (name !== "tennis-studio") throw new Error("工作区名称错误");
  const versions = JSON.parse(sessionStorage.versions || "[]");
  const files = JSON.parse(sessionStorage.files || "{}");
  const delays = new Map();
  const failures = new Set(JSON.parse(sessionStorage.failOnce || "[]"));
  sessionStorage.removeItem("failOnce");
  const calls = [];
  window.fixture = {
    versions, files, calls, failures,
    pause(op) { delays.set(op, Promise.withResolvers()); },
    resume(op) { delays.get(op).resolve(); delays.delete(op); },
  };
  async function before(op) {
    calls.push(op);
    await delays.get(op)?.promise;
    if (failures.delete(op)) { onStatus("存储暂不可用"); throw new Error("读取或保存失败"); }
  }
  return {
    async load() {
      const saved = versions.at(-1)?.state ?? null;
      await before("load"); onStatus("工作区已就绪"); return structuredClone(saved);
    },
    async putFile(file) {
      await before("putFile");
      const id = String(Object.keys(files).length + 1);
      files[id] = Array.from(new Uint8Array(await file.arrayBuffer()));
      sessionStorage.files = JSON.stringify(files);
      return {id, name:file.name, size:file.size, type:file.type};
    },
    async getFile(ref) {
      await before("getFile");
      if (!files[ref.id]) throw new Error("原件不可用");
      return new File([new Uint8Array(files[ref.id])], ref.name, {type:ref.type});
    },
    async save(state, label) {
      await before("save");
      versions.push({revision:versions.length + 1, at:new Date().toISOString(), label, state});
      sessionStorage.versions = JSON.stringify(versions);
      onStatus("制片进度已保存");
    },
    async history() {
      await before("history");
      return versions.map(({revision, at, label}) => ({revision, at, label})).reverse();
    },
    async readRevision(number) {
      await before("readRevision");
      return structuredClone(versions.find(row => row.revision === number).state);
    },
  };
}
