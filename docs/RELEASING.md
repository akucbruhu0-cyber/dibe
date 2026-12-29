# שחרור גרסה ועדכון אוטומטי

העדכון האוטומטי עובד בשלושה חלקים: **מפתח עדכון** (האפליקציה מקבלת רק קבצים שחתומים בו), **תעודת חתימה למק** (כדי שההרשאות יישמרו אחרי עדכון), ו-`latest.json` שנמצא ב-release האחרון.

## הגדרה חד-פעמית

הפקודות כאן מבקשות סיסמאות. להקליד אותן רק בטרמינל שלך.

### 1. מפתח העדכון
המפתח שמוגדר היום הגיע מ-Vibe, ואין לנו את החלק הפרטי שלו.

```bash
cd desktop && pnpm tauri signer generate -w ~/.tauri/dibe-updater-2.key
```

- **לגבות את `~/.tauri/dibe-updater-2.key` ואת הסיסמה** במקום נפרד מהמחשב. אם הם יאבדו, לא יהיה אפשר לשלוח עוד עדכונים לאף התקנה קיימת.
- הקובץ `dibe-updater-2.key.pub` הוא ציבורי. את התוכן שלו מכניסים ל-`desktop/src-tauri/tauri.conf.json`:

```json
"updater": {
    "pubkey": "<התוכן של dibe-updater-2.key.pub>",
    "endpoints": ["https://github.com/akucbruhu0-cyber/dibe/releases/latest/download/latest.json"]
}
```

באותו commit:
- מעדכנים את הבדיקה `updater_has_no_endpoints_in_the_fork` ב-`desktop/src/lib/fork-config.test.ts`, כך שתדרוש את הכתובת הזו.
- משאירים `createUpdaterArtifacts: false`. ה-workflow אורז וחותם בעצמו, ובנייה מקומית (`chore upgrade`) לא צריכה את המפתח.
- מעדכנים את `PRIVACY.md`: כתוב בו שאין בדיקות עדכון. מעכשיו DIBE פונה ל-GitHub בהפעלה, כל 6 שעות ובלחיצה על "בדוק עדכונים".

### 2. תעודת החתימה למק
ב-**Keychain Access → Certificate Assistant → Create a Certificate**:
- Name: `DIBE Self-Signed`
- Identity Type: **Self Signed Root**
- Certificate Type: **Code Signing**
- לסמן **Let me override defaults** ולקבוע תוקף ארוך (3650 ימים).

אחר כך מייצאים אותה כקובץ `.p12` עם סיסמה, **ומגבים אותה**. תעודה חדשה תיחשב אפליקציה אחרת, וההרשאות יתאפסו.

### 3. הסודות ב-GitHub
כל פקודה מבקשת את הערך בלי להציג אותו, חוץ מהשתיים הראשונות שקוראות מקובץ:

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY -R akucbruhu0-cyber/dibe < ~/.tauri/dibe-updater-2.key
```

```bash
base64 -i <path-to>/dibe-signing.p12 | gh secret set MACOS_CERT_P12 -R akucbruhu0-cyber/dibe
```

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R akucbruhu0-cyber/dibe
```

```bash
gh secret set MACOS_CERT_PASSWORD -R akucbruhu0-cyber/dibe
```

```bash
gh secret set MACOS_SIGN_IDENTITY -R akucbruhu0-cyber/dibe --body "DIBE Self-Signed"
```

## שער בדיקה, לפני השחרור הראשון
צריך להוכיח את שלושת הדברים האלה בפועל. עוד לא הוכחנו אף אחד מהם:
1. עדכון מגרסה חתומה לגרסה חתומה גבוהה יותר מצליח.
2. אחרי העדכון, המיקרופון והקלטת המערכת עובדים בלי לבקש הרשאה שוב.
3. ההגדרות, המודלים והתמלולים נשארים.

ב-Windows בודקים את אותם דברים על מכשיר אמיתי. **אם ההרשאות מתאפסות במק, לא מפרסמים.** קודם מחליטים אם לעבור לחתימת Apple Developer.

## כל שחרור
1. מעדכנים את הגרסה ב-`desktop/src-tauri/tauri.conf.json` ואת `CHANGELOG.md`, מבצעים merge ל-`main` ודוחפים.
2. יוצרים **טיוטת** release עם תג:
   ```bash
   gh release create v1.5.0 --draft --title "DIBE 1.5.0" --notes-file <notes.md> -R akucbruhu0-cyber/dibe
   ```
3. בונים את ה-APK ומעלים אותו לטיוטה בשם `dibe-android-arm64.apk`.
4. מריצים את ה-workflow **Release** עם התג. הוא בונה את שני המקים ואת Windows, חותם, יוצר `latest.json`, **ורק אז מפרסם**.

**אם בניית Apple Silicon נכשלת ב-CI:** היא עוד לא רצה שם אף פעם, ולכן זה אפשרי. במצב הזה לא מפרסמים ידנית בלי `latest.json` מלא. שולחים לי את הלוג.

## מה לדעת
- מי שמותקנת אצלו 1.4.0 או גרסה ישנה יותר חייב להתקין את 1.5.0 **ידנית פעם אחת**, כי בגרסאות האלה העדכון כבוי.
- בהתקנה הידנית הראשונה במק עדיין תופיע אזהרת Gatekeeper, ו-macOS יבקש שוב את ההרשאות.
- בטלפון אין עדכון אוטומטי.
