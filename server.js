"use strict";

const { execFile, spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || 3860);
const UYGULAMA = "Sipariş Kontrol";
const SURUM = "0.1.7";

/* -------------------- yardımcılar (saf / test edilebilir) -------------------- */

function pad(n) {
  return String(n).padStart(4, "0");
}

function firmaTablo(firma, ad) {
  return `F${pad(firma)}${ad}`;
}

function sayfaYolu(pathname) {
  const yol = String(pathname || "/").replace(/\/+$/, "") || "/";
  return yol;
}

function sayfaYoluMu(pathname) {
  const yol = sayfaYolu(pathname);
  return yol === "/" || yol === "/index.html" || yol === "/vade" || yol === "/geciken" || yol === "/faturalama";
}

function donemTablo(firma, donem, ad) {
  return `F${pad(firma)}D${pad(donem)}${ad}`;
}

function sqlMetin(deger) {
  return String(deger || "").replace(/'/g, "''");
}

function tamSayi(value, max = 9999) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) return null;
  return n;
}

function metin(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001F]+/g, "").trim().slice(0, max || 200);
}

function ara(value) {
  return String(value ?? "").replace(/[%_\[\];']/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** TBLDONEM satırındaki yıl alanlarından ilk geçerli yılı seçer. Takvim yılına düşmez. */
function donemYilSec(degerler) {
  for (const deger of degerler) {
    const n = Number(String(deger || "").trim()) || 0;
    if (n >= 1990 && n <= 2100) return n;
  }
  return 0;
}

function belgeNoYil(belge) {
  const yazi = String(belge || "").toUpperCase();
  const es = yazi.match(/(?:^|[^0-9])(20\d{2})(?:[^0-9]|$)/) || yazi.match(/(20\d{2})/);
  const yil = Number(es?.[1]) || 0;
  return yil >= 1990 && yil <= 2100 ? yil : 0;
}

function trNormalize(yazi) {
  return String(yazi || "")
    .toLocaleUpperCase("tr-TR")
    .replace(/İ/g, "I")
    .replace(/İ/g, "I");
}

function arti1MarketMi(kod, ad) {
  const temiz = trNormalize(String(kod || "") + " " + String(ad || ""));
  return /ARTI\s*1/.test(temiz) || /CARTI02/.test(temiz) || /ARTI1S[UÜ]PERMARKET/.test(temiz.replace(/\s+/g, ""));
}

/**
 * Sargable dönem yılı kilidi. YEAR()/PATINDEX yok.
 * b.TARIH >= '{yil}-01-01' AND b.TARIH < '{yil+1}-01-01'
 */
function donemYilSqlFiltre(yil, alias = "b") {
  const n = Number(yil) || 0;
  if (!(n >= 1990 && n <= 2100)) return "";
  return `
  AND ${alias}.TARIH >= '${n}-01-01'
  AND ${alias}.TARIH < '${n + 1}-01-01'`;
}

/** Belge numarasına gömülü 20xx yılı seçilen yıldan farklıysa satır düşülür. */
function belgeYilUyumsuz(belge, yil) {
  const belgeYil = belgeNoYil(belge);
  return Boolean(belgeYil && yil && belgeYil !== yil);
}

/**
 * Artı1 / CARTI02 / ARTI 1 SÜPERMARKET: tarih veya belge yılı seçilen yıldan
 * farklıysa açıkça hariç tut (kemer + askı).
 */
function arti1DonemDisindaMi(kod, ad, tarih, belge, yil) {
  if (!arti1MarketMi(kod, ad)) return false;
  const tarihYil = Number(String(tarih || "").slice(0, 4)) || 0;
  if (tarihYil && tarihYil !== yil) return true;
  if (belgeYilUyumsuz(belge, yil)) return true;
  if (!tarihYil && !(Number(yil) >= 1990)) return true;
  return false;
}

function satirDonemdeMi(satir, yil) {
  if (!(yil >= 1990 && yil <= 2100)) return false;
  const tarih = String(satir.tarih || "").slice(0, 10);
  if (!tarih || tarih < `${yil}-01-01` || tarih >= `${yil + 1}-01-01`) return false;
  if (belgeYilUyumsuz(satir.belgeNo, yil)) return false;
  // Bilinen eski dönem Artı1 / Balcı belgeleri 2026 listesinde asla görünmez.
  const belge = String(satir.belgeNo || "").trim().toUpperCase();
  for (const hedef of SATISA_KAPAT) {
    if (hedef.donemYil === yil && belge === String(hedef.belge).toUpperCase()) return false;
  }
  if (arti1DonemDisindaMi(satir.cariKod, satir.cariAd, satir.tarih, satir.belgeNo, yil)) return false;
  // Artı1 Market: seçilen TBLDONEM yılı dışında kalan tüm açık satırlar elenir (tarih boş/yanlış olsa da).
  if (arti1MarketMi(satir.cariKod, satir.cariAd)) {
    const tarihYil = Number(tarih.slice(0, 4)) || 0;
    if (tarihYil !== yil) return false;
  }
  return true;
}

const SATISA_KAPAT = [
  { donemYil: 2026, belge: "A0000009", tarih: "2021-03-31", firmaKod: "CARTI02", firmaAd: "ARTI 1" },
];

function kontrolDene() {
  const hatalar = [];
  const assert = (ok, mesaj) => {
    if (!ok) hatalar.push(mesaj);
  };

  assert(donemYilSec(["0", "26", "2026", "1"]) === 2026, "donemYilSec 2026 seçmeli");
  assert(donemYilSec(["2024"]) === 2024, "donemYilSec 2024");
  assert(donemYilSec(["88", "ab"]) === 0, "donemYilSec geçersizde 0 (takvim yılı yok)");
  assert(donemYilSec([]) === 0, "donemYilSec boş listede takvim yılına düşmez");

  assert(arti1MarketMi("CARTI02", "X"), "CARTI02 Artı1");
  assert(arti1MarketMi("", "ARTI 1 SÜPERMARKET"), "ARTI 1 SÜPERMARKET");
  assert(arti1MarketMi("", "Artı1 Market"), "Artı1 Market");
  assert(!arti1MarketMi("C0001", "BAŞKA CARİ"), "normal cari Artı1 değil");

  assert(belgeYilUyumsuz("BST2021000000001", 2026), "belge 2021 ≠ 2026");
  assert(!belgeYilUyumsuz("A0000009", 2026), "belgede yıl yoksa uyumsuz sayma");
  assert(belgeYilUyumsuz("SIP2024-01", 2026), "SIP2024 ≠ 2026");

  assert(
    arti1DonemDisindaMi("CARTI02", "ARTI 1 SÜPERMARKET", "2021-03-31", "A0000009", 2026),
    "Artı1 2021 satırı 2026'da hariç"
  );
  assert(
    !arti1DonemDisindaMi("CARTI02", "ARTI 1", "2026-02-01", "A20260001", 2026),
    "Artı1 2026 satırı kalsın"
  );

  const sql = donemYilSqlFiltre(2026);
  assert(/TARIH\s*>=\s*'2026-01-01'/.test(sql), "yıl SQL tarih aralığı başlangıç");
  assert(/TARIH\s*<\s*'2027-01-01'/.test(sql), "yıl SQL tarih aralığı bitiş");
  assert(!/\bYEAR\s*\(/i.test(sql), "yıl SQL YEAR() kullanmamalı");
  assert(!/PATINDEX/i.test(sql), "yıl SQL PATINDEX kullanmamalı");

  assert(
    !satirDonemdeMi({ tarih: "2021-03-31", belgeNo: "A0000009", cariKod: "CARTI02", cariAd: "ARTI 1 SÜPERMARKET" }, 2026),
    "CARTI02 2021 satırı dönem dışı"
  );
  assert(
    !satirDonemdeMi({ tarih: "2024-05-01", belgeNo: "X", cariKod: "C1", cariAd: "A" }, 2026),
    "2024 tarih 2026 dışında"
  );
  assert(
    satirDonemdeMi({ tarih: "2026-03-01", belgeNo: "B1", cariKod: "C1", cariAd: "A" }, 2026),
    "2026 satırı dönem içinde"
  );
  assert(sayfaYoluMu("/vade"), "/vade uygulama sayfası");
  assert(sayfaYoluMu("/vade/"), "/vade/ uygulama sayfası");
  assert(sayfaYoluMu("/geciken"), "/geciken uygulama sayfası");
  assert(!sayfaYoluMu("/api/vade"), "API yolu sayfa değil");
  assert(!sayfaYoluMu("/yok"), "bilinmeyen yol sayfa değil");

  if (hatalar.length) {
    console.error("kontrol-dene BAŞARISIZ:");
    for (const h of hatalar) console.error(" -", h);
    process.exit(1);
  }
  console.log("kontrol-dene OK: donemYilSec, Artı1 hariç, sargable tarih kilidi");
  process.exit(0);
}

if (process.argv.includes("--kontrol-dene")) {
  kontrolDene();
}

/* -------------------- UDL / SQL erişimi (Vega tarzı, sade) -------------------- */

function kurulumKok() {
  return join(process.env.LOCALAPPDATA || tmpdir(), "Siparis Kontrol");
}

function ilkVarolan(adaylar) {
  return adaylar.find((yol) => yol && existsSync(yol)) || "";
}

function udlKayitDosyasi() {
  return join(kurulumKok(), "udl-yol.txt");
}

function udlKayitliYol() {
  try {
    const yol = readFileSync(udlKayitDosyasi(), "utf8").replace(/^\uFEFF/, "").trim();
    if (yol && existsSync(yol)) return yol;
  } catch { /* yok */ }
  return "";
}

function udlStandartBul() {
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const ad = join("Common Files", "System", "Ole DB", "Data Links", "vegacon.udl");
  return ilkVarolan([
    join(dirname(process.execPath), "vegacon.udl"),
    join(__dirname, "vegacon.udl"),
    join(pf86, ad),
    join(pf, ad),
  ]) || "";
}

function udlBul() {
  if (process.env.VEGA_UDL && existsSync(process.env.VEGA_UDL)) return process.env.VEGA_UDL;
  return udlStandartBul() || udlKayitliYol();
}

function sqlcmdBul() {
  if (process.env.SQLCMD) return existsSync(process.env.SQLCMD) ? process.env.SQLCMD : "";
  if (process.platform !== "win32") return "";
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const surumler = ["180", "170", "160", "150", "140", "130"];
  const adaylar = [];
  for (const kok of [pf, pf86]) {
    for (const surum of surumler) {
      adaylar.push(join(kok, "Microsoft SQL Server", "Client SDK", "ODBC", surum, "Tools", "Binn", "SQLCMD.EXE"));
      adaylar.push(join(kok, "Microsoft SQL Server", surum, "Tools", "Binn", "SQLCMD.EXE"));
    }
  }
  const bulunan = ilkVarolan(adaylar);
  if (bulunan) return bulunan;
  try {
    const cikti = require("node:child_process").execFileSync("where.exe", ["sqlcmd"], { encoding: "utf8", windowsHide: true });
    const satir = cikti.split(/\r?\n/).map((s) => s.trim()).find((s) => s && existsSync(s));
    if (satir) return satir;
  } catch { /* sqlcmd yok */ }
  return "";
}

let UDL = udlBul();
const SQLCMD = sqlcmdBul();

function udlCoz(yol) {
  if (!yol || !existsSync(yol)) return null;
  const buffer = readFileSync(yol);
  let text = buffer.toString("utf8");
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) text = buffer.toString("utf16le");
  const line = text.split(/\r?\n/).find((item) => /provider\s*=/i.test(item)) || "";
  if (!line) return null;
  const take = (name) => {
    const match = line.match(new RegExp(`${name}\\s*=\\s*([^;]*)`, "i"));
    return match ? match[1].trim() : "";
  };
  const integrated = /integrated security\s*=\s*(sspi|true|yes)/i.test(line);
  const user = take("user id");
  return {
    server: take("data source") || "(local)",
    database: take("initial catalog") || "VEGADB",
    user,
    password: take("password"),
    integrated: integrated || !user,
  };
}

function readUdl(yol = UDL) {
  return udlCoz(yol) || { server: "(local)", database: "VEGADB", user: "", password: "", integrated: true };
}

const link = readUdl();
const semaOnbellek = new Map();

function baglantiUygula(yol) {
  UDL = yol && existsSync(yol) ? yol : "";
  const okunan = readUdl(UDL);
  link.server = okunan.server;
  link.database = okunan.database;
  link.user = okunan.user;
  link.password = okunan.password;
  link.integrated = okunan.integrated;
  semaOnbellek.clear();
}

function baglantiOzet() {
  return {
    udlVar: Boolean(UDL && existsSync(UDL)),
    udl: UDL || "",
    server: link.server,
    database: link.database,
  };
}

function decodeSql(value) {
  return Buffer.isBuffer(value) ? value.toString("utf8") : String(value ?? "");
}

function parseJsonMetin(text) {
  text = String(text || "").replace(/^\uFEFF/, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, "").trim();
  if (!text) return [];
  const slices = [text];
  const objectStart = text.indexOf("{");
  const objectEnd = text.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) slices.push(text.slice(objectStart, objectEnd + 1));
  const arrayStart = text.indexOf("[");
  const arrayEnd = text.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) slices.push(text.slice(arrayStart, arrayEnd + 1));
  for (const slice of slices) {
    try {
      const parsed = JSON.parse(slice);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch { /* devam */ }
  }
  throw new Error("SQL sonucu okunamadı");
}

function sqlHata(error) {
  const detail = [error && error.stderr, error && error.stdout, error && error.message]
    .map((v) => (v == null ? "" : decodeSql(v).trim()))
    .filter(Boolean)
    .join(" ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(" ");
  return new Error(detail.slice(0, 400) || "SQL sorgusu çalışmadı");
}

function sqlKimlikleri() {
  const denemeler = [];
  if (link.user && !link.integrated) denemeler.push(["-U", link.user, "-P", link.password]);
  denemeler.push(["-E"]);
  return denemeler;
}

function sqlCalistir(sql, args) {
  const dosya = join(tmpdir(), `sk-${randomBytes(8).toString("hex")}.sql`);
  writeFileSync(dosya, Buffer.from(`\uFEFF${sql}`, "utf16le"));
  const calistir = (kimlik) => execFileAsync(
    SQLCMD,
    ["-S", link.server, "-d", link.database || "VEGADB", "-C", ...kimlik, "-b", ...args, "-i", dosya],
    { windowsHide: true, encoding: "buffer", maxBuffer: 32 * 1024 * 1024 }
  );
  const denemeler = sqlKimlikleri();
  const sirayla = (index) => calistir(denemeler[index]).catch((error) => {
    if (index + 1 < denemeler.length) return sirayla(index + 1);
    throw error;
  });
  return sirayla(0).finally(() => {
    try { unlinkSync(dosya); } catch { /* geçici */ }
  });
}

function psSqlHazirla(sql, mod) {
  if (mod === "bayt") return { sql, sarmal: "bayt" };
  if (mod !== "json") return { sql, sarmal: "satir" };
  const tek = /FOR\s+JSON\s+PATH\s*,\s*WITHOUT_ARRAY_WRAPPER/i.test(sql);
  const temiz = sql.replace(/\s+FOR\s+JSON\s+PATH\s*(,\s*WITHOUT_ARRAY_WRAPPER)?\s*;?\s*$/i, "");
  return { sql: temiz, sarmal: tek ? "nesne" : "dizi" };
}

function sqlBaglantilari() {
  const baglar = [];
  if (link.user && !link.integrated) {
    baglar.push(`Server=${link.server};Database=${link.database};User ID=${link.user};Password=${link.password};TrustServerCertificate=True`);
  }
  baglar.push(`Server=${link.server};Database=${link.database};Integrated Security=True;TrustServerCertificate=True`);
  return baglar;
}

function psBirKerelik(sql, mod) {
  const hazir = psSqlHazirla(sql, mod);
  const id = randomBytes(8).toString("hex");
  const kok = join(tmpdir(), `sk-${id}`);
  const sqlDosya = `${kok}.sql`;
  const outDosya = `${kok}.out`;
  const errDosya = `${kok}.err`;
  const ps1 = `${kok}.ps1`;
  writeFileSync(sqlDosya, Buffer.from(`\uFEFF${hazir.sql}`, "utf16le"));
  const b64 = (value) => Buffer.from(String(value), "utf16le").toString("base64");
  const baglar = sqlBaglantilari();
  const govde = [
    "$ErrorActionPreference = 'Stop'",
    `$sqlPath = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(sqlDosya)}'))`,
    `$outPath = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(outDosya)}'))`,
    `$errPath = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(errDosya)}'))`,
    `$sarmal = '${hazir.sarmal}'`,
    `$aday = @(${baglar.map((cs) => "'" + b64(cs) + "'").join(",")})`,
    "function HataYaz($err) {",
    "  $ex = $err.Exception; $mesajlar = New-Object System.Collections.Generic.List[string]",
    "  while ($ex) { if ($ex.Errors) { foreach ($e in $ex.Errors) { if ($e.Message) { $mesajlar.Add($e.Message) } } } elseif ($ex.Message) { $mesajlar.Add($ex.Message) }; $ex = $ex.InnerException }",
    "  if ($mesajlar.Count -eq 0) { $mesajlar.Add([string]$err) }",
    "  [IO.File]::WriteAllText($errPath, (($mesajlar | Select-Object -Unique) -join ' '), (New-Object System.Text.UTF8Encoding $false))",
    "}",
    "function Yazi($v) { if ($null -eq $v -or $v -is [DBNull]) { return '' }; if ($v -is [string]) { return $v }; if ($v -is [IFormattable]) { return $v.ToString([Globalization.CultureInfo]::InvariantCulture) }; return [string]$v }",
    "try {",
    "  Add-Type -AssemblyName System.Data",
    "  $conn = $null; $sonHata = $null",
    "  foreach ($b64x in $aday) {",
    "    $cs = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($b64x))",
    "    $deneme = New-Object System.Data.SqlClient.SqlConnection $cs",
    "    try { $deneme.Open(); $conn = $deneme; break } catch { $sonHata = $_; $deneme.Dispose() }",
    "  }",
    "  if (-not $conn) { throw $sonHata }",
    "  try {",
    "    $cmd = $conn.CreateCommand(); $cmd.CommandTimeout = 180",
    "    $cmd.CommandText = [IO.File]::ReadAllText($sqlPath, [Text.Encoding]::Unicode).TrimStart([char]0xFEFF)",
    "    $reader = $cmd.ExecuteReader()",
    "    $satirlar = New-Object System.Collections.Generic.List[object]",
    "    $sb = New-Object System.Text.StringBuilder",
    "    if ($reader.FieldCount -gt 0) {",
    "      while ($reader.Read()) {",
    "        if ($sarmal -eq 'satir') {",
    "          $parca = New-Object System.Collections.Generic.List[string]",
    "          for ($i = 0; $i -lt $reader.FieldCount; $i++) { if ($reader.IsDBNull($i)) { $parca.Add('') } else { $parca.Add((Yazi $reader.GetValue($i))) } }",
    "          [void]$sb.AppendLine(($parca -join '|'))",
    "        } else {",
    "          $row = [ordered]@{}",
    "          for ($i = 0; $i -lt $reader.FieldCount; $i++) {",
    "            $ad = $reader.GetName($i); if (-not $ad -or $reader.IsDBNull($i)) { continue }",
    "            $val = $reader.GetValue($i)",
    "            $sayi = $val -is [byte] -or $val -is [int16] -or $val -is [int] -or $val -is [long] -or $val -is [decimal] -or $val -is [double] -or $val -is [single]",
    "            if ($val -is [string] -or $val -is [bool] -or $sayi) { $row[$ad] = $val } else { $row[$ad] = (Yazi $val) }",
    "          }",
    "          $satirlar.Add($row)",
    "        }",
    "      }",
    "    }",
    "    $reader.Close()",
    "    if ($sarmal -eq 'satir') { $cikti = $sb.ToString() }",
    "    elseif ($sarmal -eq 'nesne') { if ($satirlar.Count -eq 0) { $cikti = '' } else { $cikti = ConvertTo-Json -InputObject $satirlar[0] -Compress -Depth 4 } }",
    "    elseif ($satirlar.Count -eq 0) { $cikti = '[]' }",
    "    else { $cikti = ConvertTo-Json -InputObject $satirlar.ToArray() -Compress -Depth 4 }",
    "    [IO.File]::WriteAllText($outPath, $cikti, (New-Object System.Text.UTF8Encoding $false))",
    "  } finally { $conn.Close() }",
    "} catch { HataYaz $_; exit 1 }",
  ].join("\r\n");
  writeFileSync(ps1, Buffer.from(`\uFEFF${govde}`, "utf16le"));
  const sil = () => {
    for (const dosya of [sqlDosya, outDosya, errDosya, ps1]) {
      try { unlinkSync(dosya); } catch { /* geçici */ }
    }
  };
  return execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1],
    { windowsHide: true, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 }
  ).then(() => readFileSync(outDosya)).catch((error) => {
    let mesaj = "";
    try { mesaj = readFileSync(errDosya, "utf8").replace(/^\uFEFF/, "").trim(); } catch { /* yok */ }
    if (mesaj) throw new Error(mesaj.slice(0, 400));
    throw error;
  }).finally(sil);
}

function sorguMetni(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ""), "utf8");
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString("utf16le");
  return buf.toString("utf8");
}

function query(sql) {
  return psCalistir(sql, "json").then((stdout) => parseJsonMetin(sorguMetni(stdout)), (e) => { throw sqlHata(e); });
}

function queryLines(sql) {
  const ayikla = (text) => text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("(") && line.includes("|"));
  const ps = () => psCalistir(sql, "lines").then((stdout) => ayikla(sorguMetni(stdout)), (e) => { throw sqlHata(e); });
  if (process.platform === "win32" || !SQLCMD) return ps();
  return sqlCalistir(sql, ["-h", "-1", "-s", "|", "-w", "65535", "-y", "400", "-Y", "400"]).then(({ stdout }) => {
    return ayikla(decodeSql(stdout));
  }).catch(() => ps());
}

async function psCalistir(sql, mod) {
  if (process.platform !== "win32") {
    throw new Error("SQL Server bağlantısı Windows ortamında çalışır (sqlcmd/PowerShell).");
  }
  return psBirKerelik(sql, mod);
}

async function semaTablolari() {
  if (semaOnbellek.has("sema-tablolar")) return semaOnbellek.get("sema-tablolar");
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N't', name
FROM sys.objects
WHERE type IN (N'U', N'V') AND is_ms_shipped = 0;
`);
  const kume = new Set();
  for (const line of lines) {
    const ad = (line.split("|")[1] || "").trim().toUpperCase();
    if (ad) kume.add(ad);
  }
  semaOnbellek.set("sema-tablolar", kume);
  return kume;
}

async function nesneVar(ad) {
  const adlar = (Array.isArray(ad) ? ad : [ad]).map((item) => String(item).replace(/[^\w]/g, "")).filter(Boolean);
  if (!adlar.length) return "";
  const anahtar = "n:" + adlar.map((item) => item.toUpperCase()).sort().join(",");
  if (semaOnbellek.has(anahtar)) return semaOnbellek.get(anahtar);
  let sonuc = "";
  try {
    const kume = await semaTablolari();
    sonuc = adlar.find((item) => kume.has(item.toUpperCase())) || "";
  } catch {
    const liste = adlar.map((item) => `N'${item}'`).join(", ");
    const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N'v', name FROM sys.objects WHERE type IN (N'U', N'V') AND name IN (${liste});
`);
    const bulunan = new Set(lines.map((line) => (line.split("|")[1] || "").trim().toUpperCase()));
    sonuc = adlar.find((item) => bulunan.has(item.toUpperCase())) || "";
  }
  semaOnbellek.set(anahtar, sonuc);
  return sonuc;
}

async function kolonKumesi(tablo) {
  const ad = String(tablo).replace(/[^\w]/g, "");
  if (!ad) return new Set();
  const anahtar = "k:" + ad.toUpperCase();
  if (semaOnbellek.has(anahtar)) return semaOnbellek.get(anahtar);
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N'v', c.name
FROM sys.columns c
JOIN sys.objects o ON o.object_id = c.object_id
WHERE o.name = N'${ad}' AND o.type IN (N'U', N'V');
`);
  const sonuc = new Set(lines.map((line) => (line.split("|")[1] || "").trim().toUpperCase()));
  semaOnbellek.set(anahtar, sonuc);
  return sonuc;
}

function sqlKolon(kolonlar, adaylar, yedek = "N''") {
  const ad = adaylar.find((item) => kolonlar.has(String(item).toUpperCase()));
  if (!ad) return yedek;
  return `REPLACE(REPLACE(REPLACE(RTRIM(ISNULL(CAST(${ad} AS nvarchar(200)), N'')), N'|', N'/'), CHAR(13), N' '), CHAR(10), N' ')`;
}

/* -------------------- giriş / dönem -------------------- */

async function firmalariGetir() {
  const kayitlar = [];
  const firmaTabloAd = await nesneVar(["TBLFIRMA", "TBLFIRM"]);
  if (!firmaTabloAd) return kayitlar;
  const kolonlar = await kolonKumesi(firmaTabloAd);
  if (!kolonlar.has("IND")) return kayitlar;
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N'f',
  CAST(IND AS varchar(12)),
  ${sqlKolon(kolonlar, ["KOD", "FIRMAKODU"])},
  ${sqlKolon(kolonlar, ["KISAAD", "KISAADI", "FIRMAADI", "UNVAN"])},
  ${sqlKolon(kolonlar, ["AD1", "AD", "FIRMAADI", "UNVAN"])},
  ${kolonlar.has("AKTIFDONEM") ? "CAST(ISNULL(AKTIFDONEM, 0) AS varchar(12))" : "N'0'"}
FROM ${firmaTabloAd}
ORDER BY IND;
`);
  for (const line of lines) {
    const p = line.split("|");
    if ((p[0] || "").trim() !== "f") continue;
    const no = Number((p[1] || "").trim()) || 0;
    if (!no) continue;
    kayitlar.push({
      no,
      kod: (p[2] || "").trim(),
      kisaAd: (p[3] || "").trim(),
      ad: (p[4] || "").trim(),
      aktifDonem: Number(p[5]) || 0,
    });
  }
  return kayitlar;
}

async function donemleriGetir(firmaNo) {
  const liste = [];
  if (!await nesneVar("TBLDONEM")) return liste;
  const kolonlar = await kolonKumesi("TBLDONEM");
  const noKolon = ["IND", "DONEMNO"].find((ad) => kolonlar.has(ad));
  const yilKolonlar = ["YIL", "DONEMYIL", "YILI", "MALIYIL", "DONEM"].filter((ad) => kolonlar.has(ad));
  const firmaKolon = ["FIND", "FIRMANO", "FIRMA"].find((ad) => kolonlar.has(ad));
  if (!noKolon || !yilKolonlar.length) return liste;
  const where = firmaKolon ? `WHERE ${firmaKolon} = ${Number(firmaNo) || 0}` : "";
  const yilSec = yilKolonlar.map((ad) => `CAST(ISNULL(${ad}, 0) AS varchar(12))`).join(", ");
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N'd', CAST(${noKolon} AS varchar(12)), ${yilSec}
FROM TBLDONEM
${where}
ORDER BY ${noKolon};
`);
  for (const line of lines) {
    const p = line.split("|");
    if ((p[0] || "").trim() !== "d") continue;
    const no = Number((p[1] || "").trim()) || 0;
    const yil = donemYilSec(p.slice(2));
    if (no && yil) liste.push({ no, yil });
  }
  return liste;
}

/**
 * donemYil YALNIZ bu TBLDONEM satırından. Takvim yılı / başka dönem yok.
 */
async function donemYili(firma, donem) {
  const no = Number(donem) || 0;
  const firmaNo = Number(firma) || 0;
  if (!no || !firmaNo) return 0;
  const anahtar = "dy:" + firmaNo + ":" + no;
  if (semaOnbellek.has(anahtar)) return semaOnbellek.get(anahtar);
  let yil = 0;
  try {
    const lines = await queryLines(`
SET NOCOUNT ON;
IF OBJECT_ID(N'dbo.TBLDONEM', N'U') IS NULL
BEGIN
  SELECT N'y', N'0', N'0', N'0', N'0', N'0';
END
ELSE
BEGIN
  DECLARE @noCol sysname = CASE
    WHEN COL_LENGTH(N'dbo.TBLDONEM', N'IND') IS NOT NULL THEN N'IND'
    WHEN COL_LENGTH(N'dbo.TBLDONEM', N'DONEMNO') IS NOT NULL THEN N'DONEMNO'
    ELSE N'' END;
  DECLARE @firmaCol sysname = CASE
    WHEN COL_LENGTH(N'dbo.TBLDONEM', N'FIND') IS NOT NULL THEN N'FIND'
    WHEN COL_LENGTH(N'dbo.TBLDONEM', N'FIRMANO') IS NOT NULL THEN N'FIRMANO'
    WHEN COL_LENGTH(N'dbo.TBLDONEM', N'FIRMA') IS NOT NULL THEN N'FIRMA'
    ELSE N'' END;
  IF @noCol = N''
    SELECT N'y', N'0', N'0', N'0', N'0', N'0';
  ELSE
  BEGIN
    DECLARE @sql nvarchar(max) = N'SELECT N''y'''
      + CASE WHEN COL_LENGTH(N'dbo.TBLDONEM', N'YIL') IS NOT NULL THEN N', CAST(ISNULL(YIL, 0) AS varchar(12))' ELSE N', N''0''' END
      + CASE WHEN COL_LENGTH(N'dbo.TBLDONEM', N'DONEMYIL') IS NOT NULL THEN N', CAST(ISNULL(DONEMYIL, 0) AS varchar(12))' ELSE N', N''0''' END
      + CASE WHEN COL_LENGTH(N'dbo.TBLDONEM', N'YILI') IS NOT NULL THEN N', CAST(ISNULL(YILI, 0) AS varchar(12))' ELSE N', N''0''' END
      + CASE WHEN COL_LENGTH(N'dbo.TBLDONEM', N'MALIYIL') IS NOT NULL THEN N', CAST(ISNULL(MALIYIL, 0) AS varchar(12))' ELSE N', N''0''' END
      + CASE WHEN COL_LENGTH(N'dbo.TBLDONEM', N'DONEM') IS NOT NULL THEN N', CAST(ISNULL(DONEM, 0) AS varchar(12))' ELSE N', N''0''' END
      + N' FROM dbo.TBLDONEM WHERE ' + QUOTENAME(@noCol) + N' = ${no}'
      + CASE WHEN @firmaCol <> N'' THEN N' AND ' + QUOTENAME(@firmaCol) + N' = ${firmaNo}' ELSE N'' END;
    EXEC sp_executesql @sql;
  END
END
`);
    yil = donemYilSec((lines[0] || "").split("|").slice(1));
  } catch { /* okunamadı */ }
  semaOnbellek.set(anahtar, yil);
  return yil;
}

async function kullanicilariGetir() {
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT N'u',
  RTRIM(ISNULL(USERNAME, N'')),
  RTRIM(ISNULL(AD, N'')),
  RTRIM(ISNULL(SOYAD, N'')),
  CAST(ISNULL(FIRMA, 0) AS varchar(12)),
  CAST(ISNULL(DONEM, 0) AS varchar(12)),
  CASE WHEN NULLIF(LTRIM(RTRIM(ISNULL(SIFRE, N''))), N'') IS NULL THEN N'0' ELSE N'1' END
FROM TBLUSERS
WHERE ISNULL(USERNAME, N'') <> N''
ORDER BY USERNAME;
`);
  const kullanicilar = [];
  for (const line of lines) {
    const p = line.split("|");
    if ((p[0] || "").trim() !== "u") continue;
    const kullanici = (p[1] || "").trim();
    if (!kullanici) continue;
    kullanicilar.push({
      kullanici,
      ad: (p[2] || "").trim(),
      soyad: (p[3] || "").trim(),
      firma: Number(p[4]) || 0,
      donem: Number(p[5]) || 0,
      sifreVar: (p[6] || "").trim() === "1" ? 1 : 0,
    });
  }
  return kullanicilar;
}

const oturumlar = new Map();
const eskiYilKapatOnbellek = new Map();

function oturum(req) {
  const header = String(req.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return token && oturumlar.get(token);
}

/** İsteğe bağlı tek seferlik: dönem yılı dışındaki açık siparişleri STATUS=1 yap. Her yenilemede değil. */
async function eskiYilAciklariKapat(firma, donem, yil) {
  if (!(yil >= 1990 && yil <= 2100)) return 0;
  const anahtar = String(firma) + ":" + String(donem) + ":" + String(yil);
  if (eskiYilKapatOnbellek.has(anahtar)) return 0;
  eskiYilKapatOnbellek.set(anahtar, Date.now());
  const baslikAd = donemTablo(firma, donem, "TBLALSIPBASLIK");
  const baslik = await nesneVar(baslikAd);
  if (!baslik) return 0;
  const kolon = await kolonKumesi(baslik);
  if (!kolon.has("STATUS") || !kolon.has("TARIH")) return 0;
  const set = ["STATUS = 1"];
  if (kolon.has("LADATE")) set.push("LADATE = GETDATE()");
  const hedefler = SATISA_KAPAT.filter((item) => item.donemYil === yil);
  const ozelOr = hedefler.map((item) =>
    `(RTRIM(b.BELGENO) = N'${sqlMetin(item.belge)}' AND b.TARIH >= '${sqlMetin(item.tarih)}' AND b.TARIH < DATEADD(day, 1, '${sqlMetin(item.tarih)}'))`
  ).join(" OR ");
  const lines = await queryLines(`
SET NOCOUNT ON;
UPDATE b
SET ${set.join(", ")}
FROM ${baslik} b
WHERE ISNULL(b.IPTAL, 0) = 0
  AND ISNULL(b.STATUS, 0) = 0
  AND (
    b.TARIH IS NULL
    OR b.TARIH < '${yil}-01-01'
    OR b.TARIH >= '${yil + 1}-01-01'
    ${ozelOr ? "OR (" + ozelOr + ")" : ""}
  );
SELECT N'n', CAST(@@ROWCOUNT AS varchar(12));
`);
  return Number((lines[0] || "").split("|")[1]) || 0;
}

function yaziSql(ifade) {
  return `REPLACE(REPLACE(REPLACE(RTRIM(ISNULL(${ifade}, N'')), N'|', N'/'), CHAR(13), N' '), CHAR(10), N' ')`;
}

function sayiSql(ifade) {
  return `REPLACE(CONVERT(varchar(40), CAST(ISNULL(${ifade}, 0) AS decimal(18, 4))), N',', N'.')`;
}

async function gecikenBelgeleriGetir(firma, donem, yil, q) {
  const baslikAd = donemTablo(firma, donem, "TBLALSIPBASLIK");
  const hareketAd = donemTablo(firma, donem, "TBLALSIPHAREKET");
  const cariAd = firmaTablo(firma, "TBLCARI");
  const baslik = await nesneVar(baslikAd);
  if (!baslik) return [];
  const cariVar = await nesneVar(cariAd);
  const hareketVar = await nesneVar(hareketAd);
  const kolon = await kolonKumesi(baslik);
  if (!kolon.has("TARIH") || !kolon.has("BELGENO")) return [];

  const vadeIfade = kolon.has("TESLIMTARIHI")
    ? "ISNULL(b.TESLIMTARIHI, b.TARIH)"
    : "b.TARIH";
  const tutarIfade = kolon.has("GERCEKTOPLAM")
    ? "b.GERCEKTOPLAM"
    : kolon.has("TUTAR")
      ? "b.TUTAR"
      : "0";

  const like = q ? `%${q}%` : "";
  const aramaParca = [
    "b.BELGENO COLLATE Latin1_General_CI_AI LIKE N'" + like + "'",
    "ISNULL(b.FIRMAADI, N'') COLLATE Latin1_General_CI_AI LIKE N'" + like + "'",
  ];
  if (cariVar) {
    aramaParca.push("ISNULL(c.FIRMAKODU, N'') COLLATE Latin1_General_CI_AI LIKE N'" + like + "'");
    aramaParca.push("ISNULL(c.FIRMAADI, N'') COLLATE Latin1_General_CI_AI LIKE N'" + like + "'");
  }
  const arama = like ? `AND (${aramaParca.join(" OR ")})` : "";
  const yilSql = donemYilSqlFiltre(yil, "b");

  let lines;
  if (hareketVar) {
    const hKolon = await kolonKumesi(hareketAd);
    const miktar = hKolon.has("MIKTAR") ? "h.MIKTAR" : "0";
    const sevk = hKolon.has("SEVKEDILENMIKTAR") ? "ISNULL(h.SEVKEDILENMIKTAR, 0)" : "0";
    const htutar = hKolon.has("GERCEKTOPLAM") ? "h.GERCEKTOPLAM" : (hKolon.has("TUTAR") ? "h.TUTAR" : "0");
    const kalanTutar = `SUM(CASE
      WHEN ${miktar} > 0 THEN CAST(${htutar} AS decimal(18,4)) * ((CAST(${miktar} AS decimal(18,4)) - CAST(${sevk} AS decimal(18,4))) / CAST(${miktar} AS decimal(18,4)))
      ELSE CAST(${htutar} AS decimal(18,4))
    END)`;
    lines = await queryLines(`
SET NOCOUNT ON;
SELECT
  CAST(b.IND AS varchar(12)),
  ${yaziSql("b.BELGENO")},
  ISNULL(CONVERT(varchar(10), b.TARIH, 23), N''),
  ISNULL(CONVERT(varchar(10), ${vadeIfade}, 23), N''),
  CAST(ISNULL(b.FIRMANO, 0) AS varchar(12)),
  ${cariVar ? yaziSql("c.FIRMAKODU") : "N''"},
  ${cariVar ? yaziSql("COALESCE(NULLIF(LTRIM(RTRIM(c.FIRMAADI)), N''), b.FIRMAADI, N'')") : yaziSql("b.FIRMAADI")},
  ${sayiSql(kalanTutar)}
FROM ${baslik} b
LEFT JOIN ${hareketAd} h ON h.EVRAKNO = b.IND
${cariVar ? `LEFT JOIN ${cariAd} c ON c.IND = b.FIRMANO` : ""}
WHERE ISNULL(b.IPTAL, 0) = 0
  AND ISNULL(b.STATUS, 0) = 0
  ${yilSql}
  AND ${vadeIfade} < CAST(GETDATE() AS date)
  ${arama}
GROUP BY b.IND, b.BELGENO, b.TARIH, ${vadeIfade}, b.FIRMANO, b.FIRMAADI
  ${cariVar ? ", c.FIRMAKODU, c.FIRMAADI" : ""}
ORDER BY ${vadeIfade}, b.BELGENO;
`);
  } else {
    lines = await queryLines(`
SET NOCOUNT ON;
SELECT
  CAST(b.IND AS varchar(12)),
  ${yaziSql("b.BELGENO")},
  ISNULL(CONVERT(varchar(10), b.TARIH, 23), N''),
  ISNULL(CONVERT(varchar(10), ${vadeIfade}, 23), N''),
  CAST(ISNULL(b.FIRMANO, 0) AS varchar(12)),
  ${cariVar ? yaziSql("c.FIRMAKODU") : "N''"},
  ${cariVar ? yaziSql("COALESCE(NULLIF(LTRIM(RTRIM(c.FIRMAADI)), N''), b.FIRMAADI, N'')") : yaziSql("b.FIRMAADI")},
  ${sayiSql(tutarIfade)}
FROM ${baslik} b
${cariVar ? `LEFT JOIN ${cariAd} c ON c.IND = b.FIRMANO` : ""}
WHERE ISNULL(b.IPTAL, 0) = 0
  AND ISNULL(b.STATUS, 0) = 0
  ${yilSql}
  AND ${vadeIfade} < CAST(GETDATE() AS date)
  ${arama}
ORDER BY ${vadeIfade}, b.BELGENO;
`);
  }

  const belgeler = [];
  for (const line of lines) {
    const p = line.split("|");
    const hucre = (i) => (p[i] || "").trim();
    const sayiOku = (i) => {
      const ham = hucre(i);
      if (ham.includes(",") && ham.includes(".")) return Number(ham.replace(/\./g, "").replace(",", ".")) || 0;
      return Number(ham.replace(",", ".")) || 0;
    };
    const satir = {
      ind: Number(hucre(0)) || 0,
      belgeNo: hucre(1),
      tarih: hucre(2),
      vade: hucre(3),
      cariNo: Number(hucre(4)) || 0,
      cariKod: hucre(5),
      cariAd: hucre(6),
      tutar: sayiOku(7),
    };
    if (!satirDonemdeMi(satir, yil)) continue;
    belgeler.push(satir);
  }
  return belgeler;
}

function gecikenGrupla(belgeler) {
  const map = new Map();
  for (const b of belgeler) {
    const anahtar = String(b.cariNo || 0) + "|" + (b.cariKod || "") + "|" + (b.cariAd || "");
    if (!map.has(anahtar)) {
      map.set(anahtar, {
        cariNo: b.cariNo,
        kod: b.cariKod,
        cari: b.cariAd,
        belgeSayisi: 0,
        enEskiVade: b.vade || b.tarih,
        tutar: 0,
        belgeler: [],
        indler: [],
      });
    }
    const g = map.get(anahtar);
    g.belgeSayisi += 1;
    g.tutar += b.tutar;
    g.indler.push(b.ind);
    const belgeYazi = `${b.tarih || b.vade || ""} ${b.belgeNo}`.trim();
    g.belgeler.push(belgeYazi);
    const vade = b.vade || b.tarih || "";
    if (vade && (!g.enEskiVade || vade < g.enEskiVade)) g.enEskiVade = vade;
  }
  return [...map.values()]
    .map((g) => ({
      ...g,
      tutar: Math.round(g.tutar * 100) / 100,
      belgelerYazi: g.belgeler.join(", "),
    }))
    .sort((a, b) => String(a.enEskiVade).localeCompare(String(b.enEskiVade)));
}

async function satisaKapatKaydet(firma, donem, yil, { cariNolar = [], belgeIndler = [] } = {}) {
  const baslikAd = donemTablo(firma, donem, "TBLALSIPBASLIK");
  const baslik = await nesneVar(baslikAd);
  if (!baslik) throw new Error("Sipariş başlık tablosu yok.");
  const kolon = await kolonKumesi(baslik);
  if (!kolon.has("STATUS")) throw new Error("STATUS kolonu yok.");
  const set = ["STATUS = 1"];
  if (kolon.has("LADATE")) set.push("LADATE = GETDATE()");
  const cariler = [...new Set((cariNolar || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const belgeler = [...new Set((belgeIndler || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!cariler.length && !belgeler.length) return { adet: 0 };
  const yilSql = donemYilSqlFiltre(yil, "b");
  const kimlikSql = belgeler.length
    ? `b.IND IN (${belgeler.join(",")})`
    : `b.FIRMANO IN (${cariler.join(",")})`;
  const lines = await queryLines(`
SET NOCOUNT ON;
UPDATE b
SET ${set.join(", ")}
FROM ${baslik} b
WHERE ISNULL(b.IPTAL, 0) = 0
  AND ISNULL(b.STATUS, 0) = 0
  AND ${kimlikSql}
  ${yilSql};
SELECT N'n', CAST(@@ROWCOUNT AS varchar(12));
`);
  return { adet: Number((lines[0] || "").split("|")[1]) || 0 };
}

async function faturalamaListesi(firma, donem, yil) {
  const baslikAd = donemTablo(firma, donem, "TBLALSIPBASLIK");
  const baslik = await nesneVar(baslikAd);
  if (!baslik) return [];
  const cariAd = firmaTablo(firma, "TBLCARI");
  const cariVar = await nesneVar(cariAd);
  const yilSql = donemYilSqlFiltre(yil, "b");
  const lines = await queryLines(`
SET NOCOUNT ON;
SELECT TOP 200
  CAST(b.IND AS varchar(12)),
  ${yaziSql("b.BELGENO")},
  ISNULL(CONVERT(varchar(10), b.TARIH, 23), N''),
  CAST(ISNULL(b.FIRMANO, 0) AS varchar(12)),
  ${cariVar ? yaziSql("c.FIRMAKODU") : "N''"},
  ${cariVar ? yaziSql("COALESCE(NULLIF(LTRIM(RTRIM(c.FIRMAADI)), N''), b.FIRMAADI, N'')") : yaziSql("b.FIRMAADI")}
FROM ${baslik} b
${cariVar ? `LEFT JOIN ${cariAd} c ON c.IND = b.FIRMANO` : ""}
WHERE ISNULL(b.IPTAL, 0) = 0
  AND ISNULL(b.STATUS, 0) = 0
  ${yilSql}
ORDER BY b.TARIH DESC, b.BELGENO;
`);
  const satirlar = [];
  for (const line of lines) {
    const p = line.split("|");
    const h = (i) => (p[i] || "").trim();
    const satir = {
      ind: Number(h(0)) || 0,
      belgeNo: h(1),
      tarih: h(2),
      cariNo: Number(h(3)) || 0,
      cariKod: h(4),
      cariAd: h(5),
    };
    if (!satirDonemdeMi(satir, yil)) continue;
    satirlar.push(satir);
  }
  return satirlar;
}

/* -------------------- HTTP -------------------- */

function okuGovde(req) {
  return new Promise((resolve, reject) => {
    const parca = [];
    req.on("data", (buf) => parca.push(buf));
    req.on("end", () => {
      if (!parca.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(parca).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function gonder(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(raw);
}

function sayfaOku() {
  try {
    const { getAsset, isSea } = require("node:sea");
    if (isSea()) return Buffer.from(getAsset("index.html"));
  } catch { /* geliştirme */ }
  const yaninda = join(dirname(process.execPath), "index.html");
  if (existsSync(yaninda)) return readFileSync(yaninda);
  return readFileSync(join(__dirname, "index.html"));
}

function tarayiciAc(url) {
  if (process.env.SIPARIS_NO_BROWSER) return;
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch { /* sessiz */ }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);

    if (req.method === "GET" && url.pathname === "/favicon.ico") {
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (req.method === "GET" && sayfaYoluMu(url.pathname)) {
      const html = sayfaOku();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/baglanti") {
      gonder(res, 200, { ...baglantiOzet(), surum: SURUM, uygulama: UYGULAMA });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/udl") {
      const body = await okuGovde(req);
      const yol = metin(body.yol, 400);
      if (!yol || !existsSync(yol)) return gonder(res, 400, { error: "UDL dosyası bulunamadı.", ...baglantiOzet() });
      baglantiUygula(yol);
      try {
        await queryLines("SET NOCOUNT ON; SELECT N'ok', N'1'");
        mkdirSync(dirname(udlKayitDosyasi()), { recursive: true });
        writeFileSync(udlKayitDosyasi(), yol, "utf8");
        gonder(res, 200, { ok: true, mesaj: "Bağlantı kuruldu.", ...baglantiOzet() });
      } catch (error) {
        gonder(res, 400, { error: (error.message || "Bağlantı kurulamadı.").slice(0, 300), ...baglantiOzet() });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/kullanicilar") {
      gonder(res, 200, { items: await kullanicilariGetir() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/firmalar") {
      gonder(res, 200, { items: await firmalariGetir() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/donemler") {
      const firma = tamSayi(url.searchParams.get("firma"));
      if (!firma) return gonder(res, 400, { error: "Firma seçin." });
      gonder(res, 200, { items: await donemleriGetir(firma) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/giris") {
      const body = await okuGovde(req);
      const kullanici = metin(body.kullanici, 80);
      const sifre = metin(body.sifre, 80);
      const firma = tamSayi(body.firma);
      const donem = tamSayi(body.donem);
      if (!kullanici) return gonder(res, 400, { error: "Kullanıcı seçin." });
      if (!firma || !donem) return gonder(res, 400, { error: "Firma ve dönem seçin." });
      const rows = await query(`
SET NOCOUNT ON;
SELECT TOP 1
  IND AS no,
  USERNAME AS kullanici,
  ISNULL(AD, N'') AS ad,
  ISNULL(SOYAD, N'') AS soyad
FROM TBLUSERS
WHERE USERNAME = N'${sqlMetin(kullanici)}'
  AND (
    NULLIF(LTRIM(RTRIM(ISNULL(SIFRE, N''))), N'') IS NULL
    OR SIFRE = N'${sqlMetin(sifre)}'
  )
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`);
      const user = rows[0];
      if (!user) return gonder(res, 401, { error: "Kullanıcı adı veya şifre hatalı." });
      const donemYil = await donemYili(firma, donem);
      if (!donemYil) return gonder(res, 400, { error: "Seçilen dönem TBLDONEM kaydında yok veya yıl okunamadı." });
      const firmalar = await firmalariGetir();
      const firmaKayit = firmalar.find((f) => f.no === firma) || { kisaAd: "", ad: "", kod: "" };
      const token = randomBytes(24).toString("hex");
      oturumlar.set(token, {
        no: user.no,
        kullanici: user.kullanici,
        firma,
        donem,
        yil: donemYil,
        firmaKisa: firmaKayit.kisaAd || firmaKayit.kod || String(firma),
        firmaAd: firmaKayit.ad || firmaKayit.kisaAd || "",
      });
      // Tek seferlik (önbellekli) eski yıl açıklarını kapat — her yenilemede değil
      let kapatilan = 0;
      try { kapatilan = await eskiYilAciklariKapat(firma, donem, donemYil); } catch { /* liste yine filtreler */ }
      gonder(res, 200, {
        token,
        kullanici: user.kullanici,
        ad: [user.ad, user.soyad].filter(Boolean).join(" ") || user.kullanici,
        firma,
        donem,
        donemYil,
        firmaKisa: firmaKayit.kisaAd || firmaKayit.kod || String(firma),
        firmaAd: firmaKayit.ad || "",
        kapatilan,
        database: link.database,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/cikis") {
      const kim = oturum(req);
      if (kim) {
        const header = String(req.headers.authorization || "");
        const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
        oturumlar.delete(token);
      }
      gonder(res, 200, { ok: true });
      return;
    }

    const kim = oturum(req);
    if (url.pathname.startsWith("/api/") && !kim) {
      return gonder(res, 401, { error: "Giriş gerekli." });
    }

    if (req.method === "GET" && (url.pathname === "/api/geciken-cariler" || url.pathname === "/api/vade")) {
      const firma = tamSayi(url.searchParams.get("firma")) || kim.firma;
      const donem = tamSayi(url.searchParams.get("donem")) || kim.donem;
      const yil = await donemYili(firma, donem);
      if (!yil) return gonder(res, 400, { error: "Dönem yılı TBLDONEM'den okunamadı." });
      // Oturum yılı ile DB yılı uyuşmazsa DB'yi esas al (asla takvim yılı yok)
      const q = ara(url.searchParams.get("q"));
      const belgeler = await gecikenBelgeleriGetir(firma, donem, yil, q);
      const items = gecikenGrupla(belgeler);
      const toplam = items.reduce((s, i) => s + i.tutar, 0);
      gonder(res, 200, {
        items,
        adet: items.length,
        toplam: Math.round(toplam * 100) / 100,
        donemYil: yil,
        firma,
        donem,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/satisa-kapat") {
      const body = await okuGovde(req);
      const firma = tamSayi(body.firma) || kim.firma;
      const donem = tamSayi(body.donem) || kim.donem;
      const yil = await donemYili(firma, donem);
      if (!yil) return gonder(res, 400, { error: "Dönem yılı TBLDONEM'den okunamadı." });
      const cariNolar = Array.isArray(body.cariNolar) ? body.cariNolar : [];
      const belgeIndler = Array.isArray(body.belgeIndler) ? body.belgeIndler : [];
      const sonuc = await satisaKapatKaydet(firma, donem, yil, { cariNolar, belgeIndler });
      gonder(res, 200, { ok: true, ...sonuc, donemYil: yil });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/toplu-faturalama") {
      const firma = tamSayi(url.searchParams.get("firma")) || kim.firma;
      const donem = tamSayi(url.searchParams.get("donem")) || kim.donem;
      const yil = await donemYili(firma, donem);
      if (!yil) return gonder(res, 400, { error: "Dönem yılı TBLDONEM'den okunamadı." });
      const items = await faturalamaListesi(firma, donem, yil);
      gonder(res, 200, { items, donemYil: yil, adet: items.length });
      return;
    }

    gonder(res, 404, { error: "Bulunamadı." });
  } catch (error) {
    gonder(res, 500, { error: (error && error.message ? error.message : "Sunucu hatası").slice(0, 400) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`${UYGULAMA} v${SURUM} → ${url}`);
  console.log("UDL:", UDL || "(yok)");
  tarayiciAc(url);
});

module.exports = {
  donemYilSec,
  belgeNoYil,
  arti1MarketMi,
  arti1DonemDisindaMi,
  belgeYilUyumsuz,
  donemYilSqlFiltre,
  satirDonemdeMi,
  firmaTablo,
  donemTablo,
  sayfaYoluMu,
};
