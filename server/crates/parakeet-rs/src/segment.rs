use crate::{Token, Tokenizer, Transcription};

pub(crate) fn split_sentences(tokens: Vec<Token>, tokenizer: &Tokenizer) -> Vec<Transcription> {
    split_with(tokens, |slice| {
        let ids = slice.iter().map(|token| token.id).collect::<Vec<_>>();
        tokenizer.decode_clean(&ids)
    })
}

/// One transcription per word: a SentencePiece `▁` opens a word, and every following piece
/// without it (the rest of the word, punctuation) belongs to that word.
pub fn split_words(tokens: &[Token], tokenizer: &Tokenizer) -> Vec<Transcription> {
    words_with(
        tokens,
        |token| tokenizer.piece(token.id).is_some_and(|piece| piece.starts_with('▁')),
        |slice| {
            let ids = slice.iter().map(|token| token.id).collect::<Vec<_>>();
            tokenizer.decode_clean(&ids)
        },
    )
}

fn words_with(tokens: &[Token], starts_word: impl Fn(&Token) -> bool, decode: impl Fn(&[Token]) -> String) -> Vec<Transcription> {
    tokens
        .chunk_by(|_, next| !starts_word(next))
        .map(|word| Transcription {
            text: decode(word),
            tokens: word.to_vec(),
        })
        .collect()
}

fn split_with(tokens: Vec<Token>, decode: impl Fn(&[Token]) -> String) -> Vec<Transcription> {
    let mut segments = Vec::new();
    let mut start = 0;
    for end in 1..=tokens.len() {
        let text = decode(&tokens[start..end]);
        if ends_sentence(&text) {
            segments.push(Transcription {
                text,
                tokens: tokens[start..end].to_vec(),
            });
            start = end;
        }
    }
    if start < tokens.len() {
        let text = decode(&tokens[start..]);
        if !text.is_empty() {
            segments.push(Transcription {
                text,
                tokens: tokens[start..].to_vec(),
            });
        }
    }
    segments
}

fn ends_sentence(text: &str) -> bool {
    matches!(text.trim_end().chars().last(), Some('.' | '?' | '!' | '。' | '？' | '！'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_on_sentence_punctuation_and_preserves_timestamps() {
        let tokens = (0..5)
            .map(|index| Token {
                id: index as u32,
                frame: index * 10,
                duration_frames: 1,
            })
            .collect();
        let pieces = ["Hello", " world.", "How", " are", " you?"];
        let result = split_with(tokens, |slice| slice.iter().map(|token| pieces[token.id as usize]).collect());

        assert_eq!(result.len(), 2);
        assert_eq!(result[0].text, "Hello world.");
        assert_eq!(result[0].tokens.first().unwrap().frame, 0);
        assert_eq!(result[0].tokens.last().unwrap().frame, 10);
        assert_eq!(result[1].text, "How are you?");
        assert_eq!(result[1].tokens.first().unwrap().frame, 20);
        assert_eq!(result[1].tokens.last().unwrap().frame, 40);
    }

    #[test]
    fn groups_word_pieces_and_trailing_punctuation_into_words() {
        let pieces = ["▁של", "ום", ",", "▁", "5", "▁עולם", "."];
        let tokens = (0..pieces.len())
            .map(|index| Token {
                id: index as u32,
                frame: index * 10,
                duration_frames: 2,
            })
            .collect::<Vec<_>>();
        let result = words_with(
            &tokens,
            |token| pieces[token.id as usize].starts_with('▁'),
            |slice| {
                let text: String = slice.iter().map(|token| pieces[token.id as usize]).collect();
                text.replace('▁', " ").trim().to_owned()
            },
        );

        let words = result
            .iter()
            .map(|word| (word.text.as_str(), word.tokens[0].frame, word.tokens.last().unwrap().frame))
            .collect::<Vec<_>>();
        assert_eq!(words, [("שלום,", 0, 20), ("5", 30, 40), ("עולם.", 50, 60)]);
    }

    #[test]
    fn keeps_unpunctuated_remainder() {
        let tokens = vec![
            Token {
                id: 0,
                frame: 4,
                duration_frames: 1,
            },
            Token {
                id: 1,
                frame: 8,
                duration_frames: 1,
            },
        ];
        let pieces = ["still", " talking"];
        let result = split_with(tokens, |slice| slice.iter().map(|token| pieces[token.id as usize]).collect());

        assert_eq!(result.len(), 1);
        assert_eq!(result[0].text, "still talking");
    }
}
