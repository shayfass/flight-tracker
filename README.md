# ✈️ מעקב טיסות

אפליקציית ווב אישית למעקב אחרי מחירי טיסות, עם התראות כשהמחיר יורד.

- **האפליקציה:** https://shayfass.github.io/flight-tracker/
- **בדיקת מחירים אוטומטית:** GitHub Actions רץ כל 3 שעות (`.github/workflows/check-prices.yml`). כל מעקב נבדק לפי התדירות שהוגדרה לו.
- **מקור המחירים:** Google Flights דרך [SerpApi](https://serpapi.com) (בתוכנית החינמית יש 250 חיפושים בחודש).
- **התראות:** לטלפון דרך [ntfy](https://ntfy.sh), בתוך האפליקציה, וגם כהתראות דפדפן.

## הגדרה חד-פעמית

1. **Settings → Pages → Source: GitHub Actions**
2. **Settings → Secrets and variables → Actions → New repository secret**
   - `SERPAPI_KEY`: המפתח מ-serpapi.com
   - `NTFY_TOPIC`: שם ייחודי שקשה לנחש (למשל `flights-x7k2p9q4`). את אותו שם רושמים באפליקציית ntfy בטלפון.
3. באפליקציה: **הגדרות**, ושם מדביקים [טוקן Fine-grained](https://github.com/settings/personal-access-tokens/new) לריפו הזה בלבד, עם הרשאות *Contents: Read and write* ו-*Actions: Read and write*. הטוקן נשמר רק בדפדפן.

## מה יש בכל קובץ

| קובץ | תפקיד |
|---|---|
| `index.html`, `style.css`, `app.js` | האפליקציה (סטטית, בלי build) |
| `sw.js`, `manifest.webmanifest` | התקנה כאפליקציה (PWA) והתראות |
| `data/watches.json` | המעקבים והגדרות המכסה (נערך מהאפליקציה) |
| `data/state.json` | מחירים אחרונים והיסטוריה (נכתב על ידי הבדיקה) |
| `data/alerts.json` | התראות על ירידות מחיר |
| `scripts/check.mjs` | הסקריפט שבודק מחירים ושולח התראות |

הריפו ציבורי, ולכן גם המעקבים והמחירים שבתיקייה `data/` גלויים לכולם. המפתחות שמורים כ-Secrets ולא חשופים.
