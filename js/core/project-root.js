// The folder of the project being worked on: the root document's folder, else
// the folder open in the explorer, else null. Loaded lazily so that callers do
// not pull the compiler in at startup.
export async function projectRoot() {
  try {
    const cm = await import('../compile/compiler.js');
    const d = await cm.activeRootDir();
    if (d) return d;
  } catch (_) { /* none */ }
  try {
    const ps = await import('../solid/stores/projectStore.js');
    if (ps.projectFolder && ps.projectFolder()) return ps.projectFolder();
  } catch (_) { /* none */ }
  return null;
}
