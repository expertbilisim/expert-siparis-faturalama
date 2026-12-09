# Sipariş Kontrol

Expert Bilişim masaüstü uygulaması. Vega SQL Server (`vegacon.udl`) üzerinden seçilen **firma + dönem** için açık satış siparişlerini listeler.

Girişteki **TBLDONEM yılı** sert kilittir: 2026 dönemi seçildiğinde yalnız `TARIH` aralığı `2026-01-01` … `2027-01-01` olan belgeler gelir. CARTI02 / Artı1 SÜPERMARKET 2021–2024 satırları görünmez. Bu sayede Geciken cariler ekranı da hızlanır.

## Masaüstü exe (Windows)

1. `ExpertSiparisFaturalama.exe` dosyasını bilgisayara kopyalayın (ör. `%LOCALAPPDATA%\Siparis Kontrol\`).
2. Yanına isteğe bağlı `baslat.vbs` koyabilirsiniz.
3. Çift tıklayın. Uygulama `http://127.0.0.1:3860` üzerinde açılır.
4. SQL bağlantısı için `vegacon.udl` dosyasını exe ile aynı klasöre koyun veya ayardan seçin.

Exe derleme (geliştirici):

```bash
# Windows node.exe gerekir (SIPARIS_WIN_NODE veya /tmp/node-win/...)
npm run sea
# Çıktı: dist/ExpertSiparisFaturalama.exe
```

## Geliştirme

```bash
node server.js
node server.js --kontrol-dene
```

## Özellikler

- Giriş: `TBLUSERS`, `TBLFIRMA`, `TBLDONEM` (yıl yalnız seçilen satırdan)
- Geciken cariler: yalnız `F{firma}D{donem}TBLALSIPBASLIK` + `F{firma}TBLCARI`
- Sargable yıl filtresi (`YEAR()` yok)
- Artı1 / CARTI02 eski dönem satırları elenir
- Satışa kapatmayı kaydet: seçilen carilerde `STATUS=1`
