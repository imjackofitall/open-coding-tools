use super::{Failure, WireResult};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;
use std::{fs, io};

pub(super) const MODEL: &str = "gpt-6.2-sol";
const MAX_SAFE: u64 = (1 << 53) - 1;
/// Chipolata's settings, in the chef's home. Play Pen's Settings window writes them.
const SETTINGS: &str = "Library/Application Support/Chipolata/settings.json";
const STOP_KEY: &str = "cookSpendStopUsd";
const DEFAULT_STOP: u64 = 25_000_000;

#[derive(Clone, Debug, Default)]
pub struct Meter {
    pub context_tokens: Option<u64>,
    pub total_tokens: u64,
    pub model_context_window: Option<u64>,
    pub api_price_microusd: Option<u64>,
}

#[derive(Default)]
pub(super) struct Usage {
    current: Meter,
    unpriced: bool,
}

#[derive(Default)]
pub(super) struct ThreadUsage {
    pub standard: bool,
    pub replace: bool,
    total: u64,
    split: Split,
}

#[derive(Default, Clone, Copy)]
struct Split {
    input: u64,
    output: u64,
}

impl Split {
    fn parse(value: &Value, total: u64) -> Option<Self> {
        let input = count(&value["inputTokens"])?;
        let output = count(&value["outputTokens"])?;
        (input + output == total).then_some(Self { input, output })
    }
    fn delta(self, previous: Self) -> Option<Self> {
        Some(Self {
            input: self.input.checked_sub(previous.input)?,
            output: self.output.checked_sub(previous.output)?,
        })
    }
    fn add(self, next: Self) -> Self {
        Self {
            input: self.input + next.input,
            output: self.output + next.output,
        }
    }
    fn empty(self) -> bool {
        self.input == 0 && self.output == 0
    }
    fn price(self) -> u64 {
        4 * self.input + 15 * self.output
    }
}

#[derive(Default)]
pub(super) struct Evidence {
    pending: Split,
    responses: HashSet<String>,
    pub final_response: bool,
    pub observed: bool,
}

impl Evidence {
    pub fn complete(&self) -> bool {
        self.observed && self.final_response && self.pending.empty()
    }
    pub fn reconciled(&self) -> bool {
        self.observed && self.pending.empty()
    }
}

pub(super) fn unmetered() -> Failure {
    Failure::new(
        "codex-cook-usage",
        "Codex did not report usable final priced usage for the cook",
        "Review completed edits and check the Codex usage report before starting another cook.",
    )
}
pub(super) fn unpriced() -> Failure {
    Failure::new(
        "codex-cook-model",
        "The approved cook model or its standard rate is unavailable",
        "Check the model and Standard service tier available through the ChatGPT subscription.",
    )
}

/// The cook's spending stop in microusd: the settings file's `cookSpendStopUsd`, or US$25 when the file or the key is
/// missing. Anything else the file says refuses the cook, so a typo never runs a cook with a stop the chef didn't set.
pub(super) fn stop(home: &Path) -> WireResult<u64> {
    let path = home.join(SETTINGS);
    let refuse = |why: String| {
        Failure::new(
            "chipolata-settings",
            format!("{} {why}", path.display()),
            "Set Cook spending stop in Play Pen's Settings to a positive number of US dollars, or remove cookSpendStopUsd from the file to use US$25.",
        )
    };
    let text = match fs::read(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(DEFAULT_STOP),
        Err(e) => return Err(refuse(format!("could not be read: {e}"))),
    };
    let settings: Value =
        serde_json::from_slice(&text).map_err(|e| refuse(format!("is not valid JSON: {e}")))?;
    let Some(settings) = settings.as_object() else {
        return Err(refuse("is not a JSON object".into()));
    };
    let Some(value) = settings.get(STOP_KEY) else {
        return Ok(DEFAULT_STOP);
    };
    value
        .as_f64()
        .map(|usd| (usd * 1e6).round())
        .filter(|&micro| micro >= 1.0)
        .map(|micro| micro as u64)
        .ok_or_else(|| refuse(format!("sets {STOP_KEY} to {value}, which is not a positive number")))
}

pub(super) fn cutoff(meter: &Meter, stop: u64) -> Option<Failure> {
    meter.api_price_microusd.is_some_and(|price| price >= stop).then(|| {
        Failure::new(
            "codex-cook-cutoff",
            format!(
                "The cook reached the US${} API-equivalent usage stop set in Play Pen's Settings",
                stop as f64 / 1e6
            ),
            "Review completed edits before starting another cook. This is not a ChatGPT charge or a hard cost cap.",
        )
    })
}

fn count(value: &Value) -> Option<u64> {
    value.as_u64().filter(|&n| n <= MAX_SAFE)
}
fn optional(value: &Value, key: &str) -> WireResult<Option<u64>> {
    value
        .get(key)
        .map(|n| count(n).ok_or_else(|| Failure::protocol()))
        .transpose()
}

impl Usage {
    pub fn rollover(&mut self) -> Meter {
        self.current = Meter {
            total_tokens: self.current.total_tokens,
            api_price_microusd: self.current.api_price_microusd,
            ..Meter::default()
        };
        self.current.clone()
    }

    pub fn cumulative(
        &mut self,
        thread: &mut ThreadUsage,
        evidence: &mut Evidence,
        value: &Value,
        managed: bool,
    ) -> WireResult<Meter> {
        let last = &value["last"];
        let cumulative = &value["total"];
        let context_tokens = count(&last["totalTokens"]).ok_or_else(|| Failure::protocol())?;
        let total = count(&cumulative["totalTokens"]).ok_or_else(|| Failure::protocol())?;
        let increment = total
            .checked_sub(thread.total)
            .ok_or_else(|| Failure::protocol())?;
        let total_tokens = self
            .current
            .total_tokens
            .checked_add(increment)
            .filter(|&n| n <= MAX_SAFE)
            .ok_or_else(|| Failure::protocol())?;
        let model_context_window = match value.get("modelContextWindow") {
            None | Some(Value::Null) => None,
            Some(n) => Some(
                count(n)
                    .filter(|&n| n > 0)
                    .ok_or_else(|| Failure::protocol())?,
            ),
        };
        let context_budget_tokens = model_context_window.map(|n| n - n / 5);
        for key in [
            "cachedInputTokens",
            "cacheWriteInputTokens",
            "reasoningOutputTokens",
        ] {
            optional(last, key)?;
        }
        let mut api_price_microusd = None;
        if !self.unpriced && thread.standard {
            if let Some((split, delta, price)) = Split::parse(cumulative, total).and_then(|split| {
                let delta = split.delta(thread.split)?;
                let price = self.current.api_price_microusd.unwrap_or(0) + delta.price();
                (price <= MAX_SAFE).then_some((split, delta, price))
            }) {
                thread.split = split;
                api_price_microusd = Some(price);
                evidence.pending.input = evidence.pending.input.saturating_sub(delta.input);
                evidence.pending.output = evidence.pending.output.saturating_sub(delta.output);
                evidence.observed |= !delta.empty();
            }
        }
        if managed && api_price_microusd.is_none() {
            return Err(unmetered());
        }
        self.unpriced |= api_price_microusd.is_none();
        thread.total = total;
        thread.replace = context_budget_tokens.is_some_and(|budget| context_tokens >= budget);
        self.current = Meter {
            context_tokens: Some(context_tokens),
            total_tokens,
            model_context_window,
            api_price_microusd,
        };
        self.with_pending(evidence)
    }

    pub fn response(
        &self,
        evidence: &mut Evidence,
        response: &Value,
        no_tool: bool,
    ) -> WireResult<Meter> {
        let id = super::identifier(&response["responseId"]).ok_or_else(unmetered)?;
        let usage = &response["usage"];
        let total = count(&usage["totalTokens"]).ok_or_else(unmetered)?;
        let split = Split::parse(usage, total)
            .filter(|split| !split.empty())
            .ok_or_else(unmetered)?;
        if evidence.responses.len() == 128 || !evidence.responses.insert(id.to_owned()) {
            return Err(unmetered());
        }
        evidence.pending = evidence.pending.add(split);
        evidence.final_response = no_tool;
        self.with_pending(evidence)
    }

    fn with_pending(&self, evidence: &Evidence) -> WireResult<Meter> {
        // Raw completion precedes tool dispatch; cumulative accounting is emitted after tool drain.
        // Use that exact charge now and replace it with the cumulative delta as it arrives.
        let mut meter = self.current.clone();
        if !evidence.pending.empty() {
            meter.api_price_microusd =
                Some(self.current.api_price_microusd.unwrap_or(0) + evidence.pending.price());
            meter.total_tokens += evidence.pending.input + evidence.pending.output;
            if meter.total_tokens > MAX_SAFE || meter.api_price_microusd.unwrap_or(0) > MAX_SAFE {
                return Err(unmetered());
            }
        }
        Ok(meter)
    }
}
