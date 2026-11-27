package app.dibe.android.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * The tokens of dibe-brand-book.html. Two families: structure (paper, mint, ink, forest) builds every
 * screen and never changes; signal (spark, glow, live) marks a state and appears only while that state
 * exists. A component wearing a signal colour while nothing acts on it lies to the user.
 */
object Brand {
    /** Recording, and nothing else: the live dot, the running clock, the pressed record button. */
    val Live = Color(0xFFEE4F45)
    val LiveDark = Color(0xFFFF6A5F)
    /** The spark from the logo: the AI icon only, never a button or a heading. */
    val Spark = Color(0xFFFFB574)
    /** The five glow stops: only ever blurred, only around an AI component at work, never a fill. */
    val Glow = listOf(Color(0xFFFFC37E), Color(0xFFFF9FC2), Color(0xFFB8A4FF), Color(0xFF86D2FF), Color(0xFF93E6B0))
    /** Onboarding animation backgrounds (fixed, the videos are opaque). */
    val Night = Color(0xFF040A07)
    val Night2 = Color(0xFF0C2616)
}

object Light {
    val Paper = Color(0xFFF5FAF6)
    val Mint = Color(0xFFCDEBD5)
    val MintSoft = Color(0xFFE6F5EA)
    val Ink = Color(0xFF0F2418)
    val Forest = Color(0xFF1E6A2E)
    val Muted = Color(0xFF4D6656)
    val Line = Color(0xFFCFE0D4)
    val Card = Color(0xFFFFFFFF)
    /** Controls' outlines (off switch, field border): 3:1 on white. */
    val Control = Color(0xFF7A9483)
    /** An error is ink on a faint spark: red is recording. */
    val ErrorSurface = Color(0xFFFFEEDD)
}

object Dark {
    val Paper = Color(0xFF0C1710)
    val Mint = Color(0xFF1D3A27)
    val MintSoft = Color(0xFF13261A)
    val Ink = Color(0xFFE6F3E9)
    val Forest = Color(0xFF8FD9A2)
    val Muted = Color(0xFF9BB5A3)
    val Line = Color(0xFF24402D)
    val Card = Color(0xFF11211A)
    val Control = Color(0xFF6F8A78)
    val ErrorSurface = Color(0xFF2B2A1C)
}

/** The tokens Material's scheme has no slot for. */
@Immutable
data class DibeColors(
    val shellFrom: Color,
    val shellTo: Color,
    val glass: Color,
    val glassStrong: Color,
    val glassBorder: Color,
    /** The 1px ring of the hairline shadow. */
    val hairline: Color,
    /** Tint of the soft lift under floating cards: depth comes from pastel steps, so it stays faint. */
    val shadow: Color,
    /** The main button: forest, filled. */
    val pillDark: Color,
    val onPillDark: Color,
    /** The five glow stops, the first repeated to close the ring. */
    val glow: List<Color>,
    val glowAlpha: Float,
    /** The mint ring of white secondary pills. */
    val pillRing: Color,
    /** The newest live word, painted with the glow until the next one arrives. */
    val liveWord: List<Color>,
    val live: Color,
    val spark: Color,
    /** Find in the text: greens only. Every match, and deeper the current one. */
    val find: Color,
    val onFind: Color,
    val findActive: Color,
    val onFindActive: Color,
)

val LightDibeColors = DibeColors(
    shellFrom = Light.Paper,
    shellTo = Light.Paper,
    glass = Color.White.copy(alpha = 0.72f),
    glassStrong = Color.White.copy(alpha = 0.88f),
    glassBorder = Color.White.copy(alpha = 0.7f),
    hairline = Light.Line,
    shadow = Light.Ink,
    pillDark = Light.Forest,
    onPillDark = Color.White,
    glow = Brand.Glow + Brand.Glow.first(),
    glowAlpha = 0.75f,
    pillRing = Light.Mint,
    liveWord = listOf(Brand.Glow[2], Brand.Glow[1], Brand.Glow[0]),
    live = Brand.Live,
    spark = Brand.Spark,
    find = Color(0xFFB9E2C4),
    onFind = Light.Ink,
    findActive = Light.Forest,
    onFindActive = Light.Paper,
)

val DarkDibeColors = DibeColors(
    shellFrom = Dark.Paper,
    shellTo = Dark.Paper,
    glass = Dark.Card.copy(alpha = 0.72f),
    glassStrong = Dark.Card.copy(alpha = 0.9f),
    glassBorder = Color.White.copy(alpha = 0.07f),
    hairline = Dark.Line,
    shadow = Color.Black,
    pillDark = Dark.Forest,
    onPillDark = Dark.Paper,
    glow = Brand.Glow + Brand.Glow.first(),
    glowAlpha = 0.6f,
    pillRing = Dark.Mint,
    liveWord = listOf(Brand.Glow[2], Brand.Glow[1], Brand.Glow[0]),
    live = Brand.LiveDark,
    spark = Brand.Spark,
    find = Color(0xFF2F5D40),
    onFind = Dark.Ink,
    findActive = Dark.Forest,
    onFindActive = Dark.Paper,
)

val LocalDibeColors = staticCompositionLocalOf { LightDibeColors }
