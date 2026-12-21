# Sipariş Kontrol

Expert Bilişim masaüstü uygulaması. Vega SQL Server (`vegacon.udl`) üzerinden seçilen **firma + dönem** için açık satış siparişlerini listeler.

Girişteki **TBLDONEM yılı** sert kilittir: 2026 dönemi seçildiğinde yalnız `TARIH` aralığı `2026-01-01` … `2027-01-01` olan belgeler gelir. CARTI02 / Artı1 SÜPERMARKET 2021–2024 satırları görünmez. Bu sayede Geciken cariler ekranı da hızlanır.

## Masaüstü kurulum (Windows)

1. `ExpertSiparisFaturalama-Setup.exe` dosyasını çalıştırın.
2. Kurulum `%LOCALAPPDATA%\Expert Siparis Faturalama` klasörüne yazar, masaüstü ve Başlat kısayolu oluşturur.
3. Kısayola çift tıklayın. Uygulama `http://127.0.0.1:3860` üzerinde açılır.
4. SQL bağlantısı için `vegacon.udl` dosyasını kurulum klasörüne koyun veya giriş ekranından seçin.
5. Vadesi geçen cariler: `http://127.0.0.1:3860/vade`

Kurulum ve exe derleme (geliştirici):

```bash
# Windows node.exe gerekir (SIPARIS_WIN_NODE veya /tmp/node-win/...)
# NSIS gerekir (makensis)
npm run sea
npm run setup
# Çıktı: dist/ExpertSiparisFaturalama.exe
#         dist/ExpertSiparisFaturalama-Setup.exe
```

## Geliştirme

```bash
node server.js
node server.js --kontrol-dene
```

## Özellikler

- Giriş: `TBLUSERS`, `TBLFIRMA`, `TBLDONEM` (yıl yalnız seçilen satırdan)
- Geciken cariler ve `/vade`: yalnız `F{firma}D{donem}TBLALSIPBASLIK` + `F{firma}TBLCARI`
- Sargable yıl filtresi (`YEAR()` yok)
- Artı1 / CARTI02 eski dönem satırları elenir
- Satışa kapatmayı kaydet: seçilen carilerde `STATUS=1`
