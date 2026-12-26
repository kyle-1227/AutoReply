import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { copyFile, mkdir, writeFile, readFile, cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import assert from "node:assert/strict";

const hidden = {windowsHide:true,encoding:"utf8"};
const require = createRequire(import.meta.url);
function localDriver() {
  try { return require("playwright-core"); }
  catch (e) {
    if (e.code !== "MODULE_NOT_FOUND") throw e;
    const code = "import pathlib,playwright;print(pathlib.Path(playwright.__file__).parent / 'driver' / 'package')";
    return require(execFileSync("python",["-c",code],hidden).trim());
  }
}
export const {chromium} = localDriver();
export const options = {
  headless:true, executablePath:process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  args:["--disable-background-networking","--disable-sync","--no-first-run","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--disable-component-update"]
};

// Only an unguessable, per-run HKCU subkey is created. Never enumerate or replace installed hosts.
function registration(name, file, create) {
  assert.match(name,/^com\.autoreply\.offline\.[a-f0-9]{32}$/);
  const script = [
    "$ErrorActionPreference='Stop'",
    "$root=[Microsoft.Win32.Registry]::CurrentUser",
    "$path='Software\\Microsoft\\Edge\\NativeMessagingHosts\\' + $env:AR_TEST_HOST",
    "$old=$root.OpenSubKey($path)",
    create ?
      "if($old){throw 'Existing native host'}; $k=$root.CreateSubKey($path,[Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,[Microsoft.Win32.RegistryOptions]::Volatile); try{$k.SetValue('', $env:AR_TEST_FILE)}finally{$k.Dispose()}" :
      "if($old){$file=$old.GetValue('');$old.Dispose();if($file -cne $env:AR_TEST_FILE){throw 'Unexpected owner'};$root.DeleteSubKey($path)};if($root.OpenSubKey($path)){throw 'Cleanup failed'}"
  ].join("\n");
  execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
    {...hidden,env:{...process.env, AR_TEST_HOST:name, AR_TEST_FILE:file}});
}

export async function install(dir, {pipe,key}) {
  const name = "com.autoreply.offline." + randomBytes(16).toString("hex");
  const file = join(dir,"manifest.json"), exe = join(dir,"AutoReplyOffline.exe");
  const pub = generateKeyPairSync("rsa",{modulusLength:2048}).publicKey.export({type:"spki",format:"der"});
  const id = createHash("sha256").update(pub).digest("hex").slice(0,32).replace(/./g,c=>"abcdefghijklmnop"[parseInt(c,16)]);
  execFileSync(join(process.env.WINDIR,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo","/target:exe","/r:System.Management.dll","/r:System.Security.dll","/out:"+exe,join("installer","NativeHost.cs")],hidden);
  await mkdir(join(dir,"runtime"));
  await copyFile(process.execPath,join(dir,"runtime/node.exe"));
  await mkdir(join(dir,"server"));
  const entry = new URL("../../agent/native-bridge.mjs",import.meta.url).href;
  await writeFile(join(dir,"package.json"),JSON.stringify({type:"module"}));
  await writeFile(join(dir,"server/native-host.js"),"import {bridge} from "+JSON.stringify(entry)+";\nbridge("+
    JSON.stringify({pipe,key})+");\n");
  await writeFile(file,JSON.stringify({name,description:"AutoReply offline check",path:exe,type:"stdio",
    allowed_origins:["chrome-extension://"+id+"/"]}));
  registration(name,file,true);
  return {name,id,publicKey:pub.toString("base64"),remove:()=>registration(name,file,false)};
}

export async function profile(dir,host,binding,origin,contexts) {
  const app = join(dir,binding.ref+"-ext");
  await cp("extension",app,{recursive:true});
  const path = join(app,"manifest.json"), manifest = JSON.parse(await readFile(path,"utf8"));
  manifest.key = host.publicKey;
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await writeFile(path,JSON.stringify(manifest));
  // Pin the original readers to this fixture only in the disposable unpacked copy.
  for (const relative of ["features/listings/reader/page.js","features/reviews/archive/page.js"]) {
    const path = join(app,relative), original = await readFile(path,"utf8");
    const expected = '"https://seller-" + shop.market.toLowerCase() + ".tiktok.com"';
    assert.equal(original.split(expected).length,2);
    await writeFile(path,original.replace(expected,JSON.stringify(origin)));
  }
  const managed = {host:host.name,binding,origin};
  const background = join(app,"background.js");
  await writeFile(background,(await readFile(background,"utf8")).replace("startWorker();","startWorker("+
    JSON.stringify({managed})+");"));
  const ctx = await chromium.launchPersistentContext(join(dir,binding.ref),{...options,
    args:[...options.args,"--disable-extensions-except="+app,"--load-extension="+app]});
  contexts.push(ctx);
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:10000});
  assert.equal(new URL(worker.url()).host,host.id);
  const session = await ctx.browser().newBrowserCDPSession();
  const {processInfo} = await session.send("SystemInfo.getProcessInfo");
  const pid = processInfo.find(p=>p.type==="browser").id;
  await session.detach();
  const page = ctx.pages()[0];
  await page.goto(origin+(binding.market==="SG"?"/product/edit/9003":"/home"));
  if (binding.market==="SG") await page.locator("input").fill("尚未保存的商品标题");
  return {ctx,worker,pid,page,original:page.url(),binding};
}
