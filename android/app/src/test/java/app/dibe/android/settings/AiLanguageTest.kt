package app.dibe.android.settings

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class AiLanguageTest {
    @Test
    fun theAiWritesInTheLanguageChosenInTheApp_notThePhones() {
        assertEquals("Hebrew", aiLanguage(AppLanguage.HEBREW, phone = Locale.US))
        assertEquals("English", aiLanguage(AppLanguage.ENGLISH, phone = Locale.forLanguageTag("he-IL")))
        assertEquals("Hebrew", aiLanguage(AppLanguage.SYSTEM, phone = Locale.forLanguageTag("he-IL")))
        assertEquals("French", aiLanguage(AppLanguage.SYSTEM, phone = Locale.FRANCE))
    }
}
