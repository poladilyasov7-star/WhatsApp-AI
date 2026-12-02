# WhatsApp AI

Groq API ilə daxil olan WhatsApp şəxsi mesajlarına avtomatik cavab verən Node.js layihəsi. Dashboard mobil uyğun hazırlanıb.

> **Vacib xəbərdarlıq:** Bu layihə QR bağlantısı üçün Baileys adlı qeyri-rəsmi WhatsApp Web kitabxanasından istifadə edir. Bu, WhatsApp/Meta tərəfindən rəsmi API deyil. Hesabın məhdudlaşdırılması və sessiyanın istənilən vaxt qırılması riski var. İstifadə etməzdən əvvəl WhatsApp şərtlərini yoxla. Rəsmi və daha etibarlı inteqrasiya üçün WhatsApp Business Cloud API istifadə et (onda QR skan edilmir).

## Lokal işə salmaq

1. Node.js 20 və ya daha yenisini quraşdır.
2. Bu qovluqda terminal aç:
   ```bash
   npm install
   ```
3. `.env.example` faylını `.env` adı ilə kopyala və dəyərləri doldur:
   - `GROQ_API_KEY`: Groq Console-dan yaratdığın API açarı.
   - `ADMIN_PASSWORD`: dashboard üçün güclü şifrə.
   - `AUTH_DIR`: WhatsApp sessiya qovluğunun yolu.
4. Serveri başlat:
   ```bash
   npm start
   ```
5. Brauzerdə `http://localhost:3000` aç, admin şifrəsini daxil et.
6. Dashboard-da QR görünəndə WhatsApp → Parametrlər → Qoşulmuş cihazlar → Cihaz qoş bölməsindən skan et.

## GitHub-a yükləmək

1. GitHub-da yeni, boş repository yarat.
2. `.env` faylını heç vaxt GitHub-a yükləmə. `.gitignore` onu qoruyur.
3. Layihə qovluğunda:
   ```bash
   git init
   git add .
   git commit -m "Initial WhatsApp AI project"
   git branch -M main
   git remote add origin https://github.com/USERNAME/REPOSITORY.git
   git push -u origin main
   ```
   `USERNAME` və `REPOSITORY` hissələrini öz GitHub məlumatlarınla dəyiş.

## Render-də yayımlamaq

**Vacib:** WhatsApp sessiyasının server restartından sonra itməməsi üçün Render-də persistent disk lazımdır. `render.yaml` disk konfiqurasiyası ilə nümunə verir. Disk istifadə etmək üçün uyğun ödənişli Render planı tələb oluna bilər; pulsuz instansiya 24/7 zəmanəti vermir.

1. Render hesabında **New → Blueprint** seç və GitHub repository-ni bağla. Alternativ olaraq **New → Web Service** seç.
2. Web Service parametrləri:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
3. Persistent Disk yarat:
   - Mount Path: `/var/data`
   - `AUTH_DIR=/var/data/whatsapp-auth`
4. Environment Variables əlavə et:
   - `GROQ_API_KEY` = Groq API açarın
   - `ADMIN_PASSWORD` = güclü dashboard şifrən
   - `GROQ_MODEL` = `openai/gpt-oss-120b`
   - `AI_ENABLED` = `true`
   - `AUTH_DIR` = `/var/data/whatsapp-auth`
5. Deploy tamamlandıqdan sonra Render URL-ni aç, admin şifrəsi ilə daxil ol və QR kodu skan et.

## Dashboard funksiyaları

- WhatsApp bağlantı statusu və QR kodu
- Groq API mövcudluğu və model adı
- AI cavablarını aktiv/deaktiv etmək
- AI system prompt-u dəyişmək
- Cari server sessiyasının mesaj tarixçəsi
- WhatsApp sessiyasından çıxış

## Təhlükəsizlik və məhdudiyyətlər

- `.env`, API açarları və WhatsApp auth fayllarını GitHub-a yükləmə.
- Dashboard parolunu güclü seç və HTTPS Render URL-dən istifadə et.
- Mesaj tarixçəsi hazırda yaddaşda saxlanır; server yenidən başladıqda tarixçə silinir.
- AI yalnız mətn mesajlarına cavab verir; qrup söhbətləri, statuslar və media faylları cavablandırılmır.
- Bu versiya gələn şəxsi mesajlara cavab verir. Spam göndərmək və ya icazəsiz kütləvi mesajlaşma üçün nəzərdə tutulmayıb.
- WhatsApp Web protokolu dəyişərsə, kitabxana yeniləməsi lazım ola bilər.


## Render deployment note (fixed package layout)

The ZIP archive has `server.js`, `package.json`, and the `public/` folder at its root.
When uploading to GitHub, upload the *contents* of this project folder into the
repository root (do not create an extra nested `whatsapp-ai-full/` directory).
In Render, leave Root Directory empty. Use `npm install` as Build Command and
`npm start` as Start Command.

The server now checks whether `AUTH_DIR` is writable. If the Render disk path
is unavailable, it falls back to `/tmp/whatsapp-auth` so the web service can
start. `/tmp` is temporary: WhatsApp pairing may need to be repeated after a
restart unless a writable persistent disk is attached.


## V3 düzəlişi
Baileys ESM export uyğunluğu düzəldildi: server artıq socket factory-ni default və ya named export-dan tapır. Bu, `makeWASocket is not a function` xətasını aradan qaldırmaq üçündür. `WEB_DIR`-ə uyğun catch-all route da düzəldildi.


## AI təlimatının yadda saxlanması (V4)

Dashboard-da “Təlimatı yadda saxla” seçildikdə təlimat serverdə `settings.json` faylına yazılır və səhifə yenilənəndə yenidən yüklənir. Render Persistent Disk `/var/data` yoluna qoşulubsa, server restart və deploy-dan sonra da qalır. Disk yoxdursa, test üçün `/tmp` istifadə edilir; bu halda server restartında ayarlar itə bilər.

Render Environment: `DATA_DIR=/var/data`, `AUTH_DIR=/var/data/whatsapp-auth`, `GROQ_MODEL=openai/gpt-oss-120b`.


## V5 — Render konfiqurasiya sadələşdirilməsi

Bu layihənin `server.js` faylı dörd login environment dəyişəni tələb etmir. Dashboard girişi üçün yalnız `ADMIN_PASSWORD` istifadə olunur. `SESSION_SECRET` bu layihənin hazırkı kodunda istifadə edilmədiyi üçün Render Blueprint-dən çıxarılıb.

Render-də Manual Web Service istifadə edirsənsə, Environment bölməsində bunları yarat:
- `GROQ_API_KEY` — Groq Console-dan aldığın açar
- `ADMIN_PASSWORD` — dashboard-a giriş üçün öz şifrən
- `GROQ_MODEL` — `openai/gpt-oss-120b`
- `AI_ENABLED` — `true`
- `AUTH_DIR` — `/var/data/whatsapp-auth` (yalnız persistent disk qoşulubsa)

Build Command: `npm install`
Start Command: `npm start`
Health Check Path: `/api/health`

GitHub-a ZIP-in içindəki faylları birbaşa repository-nin əsas qovluğuna yüklə. `server.js`, `package.json`, `render.yaml`, `index.html`, `app.js`, `style.css` eyni səviyyədə olmalıdır. Render Root Directory boş saxlanmalıdır.

Əgər Render logunda yenə “Missing configuration ... four login environment variables” yazılırsa, bu ZIP-in içindəki `server.js` həmin mesajı yaratmır. Bu, Render-in başqa repository/branch/root directory və ya köhnə commit-i işə saldığını göstərir. Render Settings-də repository, branch və Root Directory-ni yoxla; son commit-in bu ZIP-dən yüklənmiş faylları ehtiva etdiyinə əmin ol.
