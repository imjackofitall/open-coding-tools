// The login account's jstack installation, found from the account's user record. jstack's routes, the commit hook's
// destination check and the display's write route run the launcher there and trust the destinations it lists, so
// no caller may choose it. The display is the one part every jstack runtime reaches, so this lives here; the CLI
// loads it as it loads the card library.
//
// Requirement: DEST-1 jstack finds the login account's installation, whatever $HOME says
// The installation's folder and its launcher SHALL come from the login account's home as the system's user record
// names it, as Go's user.LookupId reads it. Bun's os.userInfo() and os.homedir() take $HOME, which any caller sets,
// so they MUST NOT choose the destinations a landing trusts, the launcher jstack runs or where it is installed.
// Scenario: WHEN a process runs with HOME set to a folder holding an installation THEN the destination check, the
// CLI's launcher, the display's broker and the installer all name the login account's installation, never that
// folder's.
// Relied on: DEST-1 a HOME of the caller's choosing never supplies the destinations a landing trusts
// Relied on: DEST-1 the CLI's installed launcher is the login account's, whatever HOME says
// Relied on: DEST-1 the display's broker is the login account's installed launcher, whatever HOME says
// Relied on: DEST-1 the installer installs into the login account's folder, whatever HOME says
// Relied on: DEST-1 the_installed_jstack_comes_from_the_account_record_and_never_from_home
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

// Requirement: LIBC-1 jstack's TypeScript loads libc only from the system
// Every jstack TypeScript call into libc SHALL open it by its absolute system path, /usr/lib/libSystem.B.dylib. Bun
// runs with DYLD variables allowed and library validation off, so a bare "libc.dylib" is also searched for in the
// working directory, and a kitchen holding one would answer jstack's account lookup and its locks with its own code.
// Scenario: WHEN a process runs in a folder holding a libc.dylib of its own THEN the account's home and the old
// source lock are still the system's.
// Relied on: LIBC-1 a libc.dylib in the working directory never answers the account lookup or the old source lock
export const SYSTEM_LIBC = "/usr/lib/libSystem.B.dylib";

// struct passwd on Darwin: pw_name, pw_passwd, pw_uid and pw_gid, pw_change, pw_class, pw_gecos, then pw_dir.
const PW_DIR = 48;

/** The login account's home from its user record, by getpwuid. */
export function accountHome(): string {
  // Bun runs every jstack TypeScript entry point. createRequire keeps bundlers from resolving bun:ffi.
  const { dlopen, FFIType, CString, read } = createRequire(import.meta.url)("bun:ffi");
  const libc = dlopen(SYSTEM_LIBC, { getuid: { args: [], returns: FFIType.u32 }, getpwuid: { args: [FFIType.u32], returns: FFIType.ptr } });
  try {
    const record = libc.symbols.getpwuid(libc.symbols.getuid());
    if (!record) throw new Error("the login account has no user record");
    return new CString(read.ptr(record, PW_DIR)).toString();
  } finally {
    libc.close();
  }
}

/** The account's jstack folder: the launcher's bin/, its grants and its protected destinations. */
export const installationDir = () => path.join(accountHome(), "Library", "Application Support", "jstack");

/** The installed launcher. */
export const installedLauncher = () => path.join(installationDir(), "bin", "jstack");

/** The helper that keeps the chef's key sealed to the Secure Enclave (jstack/keychain), installed beside the launcher. */
export const ownerKeyHelper = () => path.join(installationDir(), "bin", "owner-key");

/** The seed (hex) of the chef's key for `account`, from `helper` once the chef approves with his fingerprint or login
 *  password, in a prompt naming the program asking (R-JSTK-51). Throws the helper's own words when he refuses or
 *  there is no key, and the spawn error (code ENOENT) when the helper is not installed. */
export function ownerSeed(account: string, helper = ownerKeyHelper()): string {
  const r = spawnSync(helper, ["read", "--account", account], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
  if (r.error) throw r.error;
  const seed = r.stdout.trim();
  if (r.status !== 0 || !/^[0-9a-f]{64}$/.test(seed)) throw new Error(r.stderr.trim() || `${helper} gave no key`);
  return seed;
}
