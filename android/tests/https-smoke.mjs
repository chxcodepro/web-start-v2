import { createServer } from "node:https";
import { readFile, writeFile, mkdtemp, readdir } from "node:fs/promises";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, delimiter } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { DATABASE_HOST, setupHooks } from "../../tests/smoke-support.mjs";

setupHooks();
process.env.AUTH_SECRET = randomUUID();
const { POST } = await import("../../src/app/api/clipboard/unlock/route.ts");
const { GET, PUT } = await import("../../src/app/api/clipboard/route.ts");
const work = await mkdtemp("artifacts/tmp/test-https-");
const key = join(work, "fixture.p12");
const secret = randomUUID();
const run = async (name, args) => promisify(execFile)(join(process.env.JAVA_HOME, "bin", name),args,{windowsHide:true});
await run("keytool",["-genkeypair","-alias","localhost","-dname","CN=localhost","-ext","SAN=ip:127.0.0.1,dns:copy.example.org","-keyalg","RSA","-validity","1","-keystore",key,"-storepass",secret]);
const objects = new Map();
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  assert.equal(url.hostname, DATABASE_HOST);
  if (url.pathname.includes("/bucket/")) return Response.json({public:false});
  const name = url.pathname.split("/").pop();
  if (request.method === "POST") {
    objects.set(name, await request.text());
    return Response.json({Key:name});
  }
  return objects.has(name) ? new Response(objects.get(name)) : Response.json({message:"Object not found"}, {status:404});
};
let queries = 0;
const server = createServer({pfx:await readFile(key),passphrase:secret}, async (req,res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.url.startsWith("/resolve")) {
    assert.equal(req.url,"/resolve?name=copy.example.org&type=A");
    assert.equal(req.headers.authorization,undefined);
    assert.equal(chunks.length,0);
    queries++;
    res.end(JSON.stringify({Status:0,Answer:[{type:5,data:"alias.example."},{type:1,data:"127.0.0.1"},{type:1,data:"192.0.2.10"}]}));
    return;
  }
  assert.equal(req.socket.servername, "copy.example.org");
  assert.equal(req.headers.host,"copy.example.org:"+server.address().port);
  const request = new Request("https://127.0.0.1"+req.url, {method:req.method,headers:req.headers,body:chunks.length ? Buffer.concat(chunks) : undefined});
  const response = await ({GET,PUT,POST})[req.method](request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const target = join(work,"ClipboardApi.java");
  const src = await readFile("android/src/ClipboardApi.java","utf8");
  assert.ok(src.includes('host + path'));
  await writeFile(target,src.replace('host + path','host + ":'+server.address().port+'" + path'));
  const dns = join(work,"SiteDns.java");
  const resolver = await readFile("android/src/SiteDns.java","utf8");
  await writeFile(dns,resolver.replace("https://223.5.5.5/","https://127.0.0.1:"+server.address().port+"/")
    .replace("addresses.add(target);",'if (!"192.0.2.10".equals(target.getHostAddress())) throw new AssertionError(); addresses.add(InetAddress.getByAddress(host, new byte[]{127,0,0,1}));'));
  const libs = "artifacts/tmp/android-deps";
  const jar = [process.env.JSON_JAR,...(await readdir(libs)).filter(x=>x.endsWith(".jar")).map(x=>join(libs,x))].join(delimiter);
  await run("javac",["-encoding","UTF-8","-cp",jar,"-d",work,target,dns,"android/tests/ApiTest.java"]);
  const {stdout} = await run("java",["-Djavax.net.ssl.trustStore="+key,"-Djavax.net.ssl.trustStorePassword="+secret,"-cp",work+delimiter+jar,"com.chxpro.webstart.clip.ApiTest"]);
  assert.equal(queries,1);
  console.log(stdout);
  const browser = await POST(new Request("https://127.0.0.1/api/clipboard/unlock",{method:"POST",body:JSON.stringify({password:"test-webstart-fixture"})}));
  assert.equal((await browser.json()).content, "同步测试 📎\n第二行\n\n另一台设备\n\n重复\n\n重复\n\nA\n\nB\nC");
  console.log("PASS browser unlock returns Java upload through local website routes");
} finally {
  server.closeAllConnections();
  server.close();
}
