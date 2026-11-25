// Runs the Android Gradle build with a suitable JDK and the Android SDK, found automatically:
//   • Gradle runs on JAVA_HOME if it is JDK 17 or 21, otherwise ~/.jdks/jdk-17* / jdk-21* (Android Studio's
//     downloads), the usual install folders, or Android Studio's bundled JBR.
//   • Capacitor 8 compiles Java 21: when Gradle runs on JDK 17, Java is compiled by an installed JDK 21+ instead
//     (a Gradle toolchain, see android/build.gradle).
//   • ANDROID_HOME / ANDROID_SDK_ROOT, otherwise the default SDK folder.
//   node scripts/gradle.js assembleDebug | bundleRelease | assembleRelease | <any gradle task>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const home = os.homedir(), win = process.platform === 'win32';
const javaVersion = (dir) => { try { const r = fs.readFileSync(path.join(dir, 'release'), 'utf8').match(/JAVA_VERSION="(\d+)/); return r ? +r[1] : 0; } catch { return 0; } };
const JDK_DIRS = [path.join(home, '.jdks'), ...(win ? ['C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Java', 'C:\\Program Files\\Microsoft'] : ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines', '/opt'])];
function installedJdks() {
  const out = [];
  for (const d of JDK_DIRS) { try { for (const n of fs.readdirSync(d)) for (const p of [path.join(d, n), path.join(d, n, 'Contents', 'Home')]) { const v = javaVersion(p); if (v) out.push([v, p]); } } catch { /* folder not there */ } }
  for (const p of [win ? 'C:\\Program Files\\Android\\Android Studio\\jbr' : '/Applications/Android Studio.app/Contents/jbr/Contents/Home']) { const v = javaVersion(p); if (v) out.push([v, p]); }
  return out;
}
function findJdk() {   // to run Gradle 8.13: JDK 17 or 21
  if ([17, 21].includes(javaVersion(process.env.JAVA_HOME || ''))) return process.env.JAVA_HOME;
  const ok = installedJdks().filter(([v]) => v === 21 || v === 17).sort((a, b) => b[0] - a[0]);
  return ok[0]?.[1] || null;
}
function findSdk() {
  for (const p of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, win ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : path.join(home, process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk')])
    if (p && fs.existsSync(path.join(p, 'platforms'))) return p;
  return null;
}

const jdk = findJdk(), sdk = findSdk();
if (!jdk) { console.error('No JDK 17 or 21 found. Install Temurin 21 (or 17) or set JAVA_HOME.'); process.exit(1); }
if (!sdk) { console.error('No Android SDK found. Install Android Studio or the command-line tools and set ANDROID_HOME.'); process.exit(1); }
const android = path.join(__dirname, '..', 'android');
fs.writeFileSync(path.join(android, 'local.properties'), `sdk.dir=${sdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`);
console.log(`Gradle runs on JDK ${javaVersion(jdk)}: ${jdk}\nAndroid SDK: ${sdk}`);

const extra = [];
if (javaVersion(jdk) < 21) {
  const javac = installedJdks().filter(([v]) => v >= 21).sort((a, b) => a[0] - b[0])[0];   // the oldest new enough
  if (!javac) { console.error('Capacitor 8 compiles Java 21: install JDK 21 (e.g. Temurin 21), or set JAVA_HOME to it.'); process.exit(1); }
  extra.push(`-PappforgeJavac=${javac[0]}`, `-Porg.gradle.java.installations.paths=${javac[1]}`, '-Porg.gradle.java.installations.auto-download=false');
  console.log(`Java compiled by JDK ${javac[0]}: ${javac[1]}`);
}
// Java's internal wake-up socket fails on some Windows setups ("Unable to establish loopback connection") when the
// temp folder path is long or 8.3-shortened: give it a folder of its own. On Windows, also trust the certificates
// Windows trusts (company proxies and antivirus HTTPS scanning re-sign downloads with a root that is in the Windows
// store but not in Java's own list).
const jtmp = path.join(android, '.jtmp'); fs.mkdirSync(jtmp, { recursive: true });
const javaOpts = [process.env.JAVA_TOOL_OPTIONS, `-Djdk.net.unixdomain.tmpdir="${jtmp}"`, win ? '-Djavax.net.ssl.trustStoreType=Windows-ROOT' : ''].filter(Boolean).join(' ');
const args = [...process.argv.slice(2), ...extra, '--console=plain'].map((a) => (win && /\s/.test(a) ? `"${a}"` : a));   // cmd.exe splits on spaces
const r = spawnSync(win ? `"${path.join(android, 'gradlew.bat')}"` : './gradlew', args,
  { cwd: android, stdio: 'inherit', shell: win, env: { ...process.env, JAVA_HOME: jdk, ANDROID_HOME: sdk, JAVA_TOOL_OPTIONS: javaOpts } });
process.exit(r.status ?? 1);
