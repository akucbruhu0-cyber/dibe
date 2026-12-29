package app.dibe.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.dibe.android.R

/** Display: Rubik 500 and 700, for headings, the brand name and big numbers. */
@OptIn(ExperimentalTextApi::class)
val Rubik = FontFamily(
    Font(R.font.rubik_regular, FontWeight.Normal),
    Font(R.font.rubik_variable, FontWeight.Medium, variationSettings = FontVariation.Settings(FontVariation.weight(500))),
    Font(R.font.rubik_bold, FontWeight.SemiBold),
    Font(R.font.rubik_bold, FontWeight.Bold),
)

/** Text: IBM Plex Sans Hebrew 400 to 600, built for long reading and justified sentences. */
val PlexSans = FontFamily(
    Font(R.font.ibm_plex_sans_hebrew_regular, FontWeight.Normal),
    Font(R.font.ibm_plex_sans_hebrew_medium, FontWeight.Medium),
    Font(R.font.ibm_plex_sans_hebrew_semibold, FontWeight.SemiBold),
    Font(R.font.ibm_plex_sans_hebrew_semibold, FontWeight.Bold),
)

/** Timecodes: IBM Plex Mono, equal-width digits so a running clock never dances. */
val PlexMono = FontFamily(
    Font(R.font.ibm_plex_mono_regular, FontWeight.Normal),
    Font(R.font.ibm_plex_mono_medium, FontWeight.Medium),
    Font(R.font.ibm_plex_mono_medium, FontWeight.SemiBold),
)

private val LightScheme = lightColorScheme(
    primary = Light.Forest,
    onPrimary = Color.White,
    primaryContainer = Light.Mint,
    onPrimaryContainer = Light.Forest,
    inversePrimary = Light.Mint,
    secondary = Light.Forest,
    onSecondary = Color.White,
    secondaryContainer = Light.MintSoft,
    onSecondaryContainer = Light.Ink,
    tertiary = Light.Mint,
    onTertiary = Light.Ink,
    background = Light.Paper,
    onBackground = Light.Ink,
    surface = Light.Card,
    onSurface = Light.Ink,
    surfaceVariant = Light.MintSoft,
    onSurfaceVariant = Light.Muted,
    // Elevation is a pastel step, never a tint or a heavy shadow.
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = Light.Card,
    surfaceContainerLow = Light.Card,
    surfaceContainer = Light.MintSoft,
    surfaceContainerHigh = Light.Card,
    surfaceContainerHighest = Light.Line,
    // M3 draws the border and thumb of an off switch, and outlined fields, in `outline`: it needs 3:1
    // on white. Decorative hairlines use outlineVariant.
    outline = Light.Control,
    outlineVariant = Light.Line,
    // Red is recording: an error is ink on a faint spark.
    error = Light.Ink,
    onError = Color.White,
    errorContainer = Light.ErrorSurface,
    onErrorContainer = Light.Ink,
)

private val DarkScheme = darkColorScheme(
    primary = Dark.Forest,
    onPrimary = Dark.Paper,
    primaryContainer = Dark.Mint,
    onPrimaryContainer = Dark.Forest,
    inversePrimary = Light.Forest,
    secondary = Dark.Forest,
    onSecondary = Dark.Paper,
    secondaryContainer = Dark.MintSoft,
    onSecondaryContainer = Dark.Ink,
    tertiary = Dark.Mint,
    onTertiary = Dark.Ink,
    background = Dark.Paper,
    onBackground = Dark.Ink,
    surface = Dark.Card,
    onSurface = Dark.Ink,
    surfaceVariant = Dark.MintSoft,
    onSurfaceVariant = Dark.Muted,
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = Dark.Paper,
    surfaceContainerLow = Dark.Card,
    surfaceContainer = Dark.MintSoft,
    surfaceContainerHigh = Dark.Mint,
    surfaceContainerHighest = Dark.Line,
    outline = Dark.Control,
    outlineVariant = Dark.Line,
    error = Dark.Ink,
    onError = Dark.Paper,
    errorContainer = Dark.ErrorSurface,
    onErrorContainer = Dark.Ink,
)

/**
 * Every paragraph takes its direction from its own words (TextDirection.Content), not from the UI
 * language: a Hebrew transcript, name or summary reads right to left with its punctuation in place
 * even when the app runs in English, and English text stays left to right in a Hebrew UI.
 */
private fun style(size: Int, weight: FontWeight = FontWeight.Normal, line: Float = 1.6f, tracking: Float = 0f, family: FontFamily = PlexSans) =
    TextStyle(
        fontFamily = family,
        fontSize = size.sp,
        fontWeight = weight,
        lineHeight = (size * line).sp,
        letterSpacing = tracking.em,
        textDirection = TextDirection.Content,
    )

/** The brand scale: Rubik for headings (Display 48/700, H1 32/700, H2 22/500), Plex for text and UI. */
private val DibeTypography = Typography(
    displaySmall = style(32, FontWeight.Bold, 1.15f, -0.01f, Rubik),
    headlineMedium = style(28, FontWeight.Bold, 1.15f, -0.01f, Rubik),
    headlineSmall = style(22, FontWeight.Medium, 1.25f, family = Rubik),
    titleLarge = style(20, FontWeight.Medium, 1.3f, family = Rubik),
    titleMedium = style(16, FontWeight.Medium, 1.35f, family = Rubik),
    titleSmall = style(14, FontWeight.Medium, 1.35f, family = Rubik),
    bodyLarge = style(16, line = 1.7f),
    bodyMedium = style(14, line = 1.6f),
    bodySmall = style(12, line = 1.5f),
    labelLarge = style(14, FontWeight.Medium, 1.2f, family = Rubik),
    labelMedium = style(12, FontWeight.Medium, 1.2f),
    // Plex Mono has no Hebrew, and wide tracking breaks Hebrew words apart: small labels stay in Plex Sans.
    labelSmall = style(11, FontWeight.Medium, 1.2f, 0.02f),
)

/** Three radii and no sharp corner: 12 for small parts, 22 for cards, 36 for hero surfaces. */
private val DibeShapes = Shapes(
    extraSmall = RoundedCornerShape(12.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(22.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(36.dp),
)

@Composable
fun DibeTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalDibeColors provides if (dark) DarkDibeColors else LightDibeColors) {
        MaterialTheme(
            colorScheme = if (dark) DarkScheme else LightScheme,
            typography = DibeTypography,
            shapes = DibeShapes,
            content = content,
        )
    }
}
