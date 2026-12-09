# Sipariş Kontrol

Expert Bilişim masaüstü web uygulaması. Vega SQL Server (`vegacon.udl`) üzerinden seçilen **firma + dönem** için açık satış siparişlerini listeler.

Girişteki **TBLDONEM yılı** sert kilittir: 2026 dönemi seçildiğinde yalnız `TARIH` aralığı `2026-01-01` … `2027-01-01` olan belgeler gelir. CARTI02 / Artı1 2021–2024 satırları görünmez.

## Çalıştırma

Windows’ta (sqlcmd veya PowerShell + `System.Data.SqlClient` gerekir):

```bash
cd expert-siparis-faturalama
node server.js
```

Tarayıcı `http://127.0.0.1:3860/` adresini açar.

İsteğe bağlı:

- `PORT=3870 node server.js` — farklı port
- `VEGA_UDL=C:\...\vegacon.udl` — UDL yolu
- `SIPARIS_NO_BROWSER=1` — tarayıcıyı otomatik açma

## Özellikler

- Giriş: `TBLUSERS`, `TBLFIRMA`, `TBLDONEM` (dönem listesinde yıl; değer = dönem no)
- Üst bilgi: `kullanıcı — firma kısa — firma ad — dönem yılı` + Çıkış
- Ayarlar: Toplu faturalamada vade uyarısı (varsayılan Açık), Otomatik kapat (Kapalı)
- Sekmeler: **Geciken cariler** | **Sipariş toplu faturalama**
- Geciken cariler: yalnız `F{firma}D{donem}TBLALSIPBASLIK` (+ hareket) ve `F{firma}TBLCARI`
- Açık belge: `IPTAL=0`, `STATUS=0`, vade geçmiş, yıl aralığı sargable (`YEAR()` yok)
- **Satışa kapatmayı kaydet**: seçilen carilerin bu dönem/yıldaki açık belgelerinde `STATUS=1`

## Kontroller

```bash
node --check server.js
node server.js --kontrol-dene
```

`--kontrol-dene` veritabanı olmadan dönem yılı ayrıştırması, Artı1 hariç tutma ve sargable tarih SQL’ini doğrular.
