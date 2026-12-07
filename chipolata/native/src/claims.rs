const CLAIM: &str = "verification: passed";

#[derive(Default)]
pub struct Claims {
    pending: String,
    rest_of_line: bool,
    fence: Option<(u8, usize)>,
}
impl Claims {
    pub fn delta(&mut self, text: &str, verified: bool) -> String {
        let mut out = String::with_capacity(text.len());
        for segment in text.split_inclusive('\n') {
            if self.rest_of_line {
                out.push_str(segment);
                self.rest_of_line = !segment.ends_with('\n');
                continue;
            }
            self.pending.push_str(segment);
            if segment.ends_with('\n') {
                self.finish_line(verified, &mut out);
            } else if !could_be_claim_or_fence(&self.pending) {
                out.push_str(&self.pending);
                self.pending.clear();
                self.rest_of_line = true;
            }
        }
        out
    }
    pub fn finish(&mut self, verified: bool) -> String {
        let mut out = String::new();
        if !self.pending.is_empty() {
            self.finish_line(verified, &mut out);
        }
        self.rest_of_line = false;
        self.fence = None;
        out
    }
    fn finish_line(&mut self, verified: bool, out: &mut String) {
        let text = self.pending.trim_end_matches(['\n', '\r']);
        let prefix = text.trim_start_matches(' ');
        if text.len() - prefix.len() <= 3 {
            if let Some(marker) = prefix
                .as_bytes()
                .first()
                .copied()
                .filter(|b| matches!(b, b'`' | b'~'))
            {
                let count = prefix.bytes().take_while(|b| *b == marker).count();
                if count >= 3 {
                    if let Some((open, min)) = self.fence {
                        if marker == open && count >= min && prefix[count..].trim().is_empty() {
                            self.fence = None;
                        }
                    } else {
                        self.fence = Some((marker, count));
                    }
                }
            }
        }
        if self.fence.is_none()
            && !verified
            && text
                .strip_suffix('.')
                .unwrap_or(text)
                .eq_ignore_ascii_case(CLAIM)
        {
            out.push_str("Verification: not confirmed by an authorised check.");
            if self.pending.ends_with('\n') {
                out.push('\n');
            }
        } else {
            out.push_str(&self.pending);
        }
        self.pending.clear();
    }
}
fn could_be_claim_or_fence(text: &str) -> bool {
    let prefix = text.trim_start_matches(' ');
    if text.len() - prefix.len() <= 3
        && (prefix.is_empty() || prefix.starts_with('`') || prefix.starts_with('~'))
    {
        return text.len() <= 256;
    }
    let partial = text.trim_end_matches('\r');
    match CLAIM.get(..partial.len()) {
        Some(expected) => partial.eq_ignore_ascii_case(expected),
        None => partial
            .strip_suffix('.')
            .is_some_and(|line| line.eq_ignore_ascii_case(CLAIM)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streamed_claim_cannot_make_a_pass_and_source_code_is_unchanged() {
        let mut guard = Claims::default();
        assert_eq!(
            guard.delta("Tool output: ok\nVerifi", false),
            "Tool output: ok\n"
        );
        assert_eq!(
            guard.delta(
                "cation: passed\n```text\nVerification: passed\n```\n",
                false
            ),
            "Verification: not confirmed by an authorised check.\n```text\nVerification: passed\n```\n"
        );
        assert_eq!(
            guard.delta("Verification: passed\n", true),
            "Verification: passed\n"
        );
    }
}
