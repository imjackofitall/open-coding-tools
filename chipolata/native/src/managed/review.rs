//! Level 3: a reviewing cook. It reads a read-only review station at the candidate and signs one decision with the
//! reviewer key jstack hands it, over descriptors 3 and 4. The key stays in this process's memory.

use super::evidence::uuid;
use super::station::{self, Channel};
use super::{Result, directory_id, hex, native_git, oid, uuid_shape};
use ring::signature::Ed25519KeyPair;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::Duration,
};

const PREFIX: &[u8] = b"jstack-review-decision-v3\0";

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase", deny_unknown_fields)]
struct Request {
    version: u32,
    role: String,
    station: PathBuf,
    slice: String,
    holder: String,
    card: String,
    #[serde(rename = "AllocationID")]
    allocation_id: String,
    brief: String,
    check: String,
    model: String,
    base: String,
    git: PathBuf,
    candidate: String,
    review_base: String,
    receipt: String,
    check_revision: String,
    reviewer_key: String,
}

/// The signed decision, its fields in the order jstack verifies.
#[derive(Serialize)]
struct Decision<'a> {
    request: &'a str,
    allocation: &'a str,
    candidate: &'a str,
    base: &'a str,
    check_revision: &'a str,
    receipt: &'a str,
    verdict: &'a str,
    findings: &'a str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerdictArgs {
    pub verdict: String,
    pub findings: String,
}

pub struct Review {
    pub workspace: PathBuf,
    pub card: String,
    pub model: String,
    pub task: String,
    pub timeout: Duration,
    allocation: String,
    candidate: String,
    base: String,
    receipt: String,
    check_revision: String,
    key: Ed25519KeyPair,
    channel: Channel,
}

impl Review {
    pub(super) fn load(input: &[u8], request: File, ack: File) -> Result<Self> {
        let req: Request = serde_json::from_slice(input)?;
        if req.version != 2
            || req.role != "review"
            || !req.station.is_absolute()
            || !req.slice.is_empty()
            || !req.check.is_empty()
            || req.holder.trim().is_empty()
            || req.card.trim().is_empty()
            || req.model.trim().is_empty()
            || !uuid_shape(&req.allocation_id)
            || !oid(&req.candidate)
            || req.base != req.candidate
            || !oid(&req.review_base)
            || !oid(&req.check_revision)
            || req.receipt.trim().is_empty()
            || req.brief.trim().is_empty()
        {
            return Err("Invalid jstack review launch request".into());
        }
        let key = signing_key(&req.reviewer_key)?;
        let path = req.station;
        if path == Path::new("/") || std::env::current_dir()? != path {
            return Err("Launch a reviewing cook in its review station".into());
        }
        directory_id(&path)?;
        let git = native_git(&req.git, &path)?;
        let mut review = Self {
            workspace: path,
            card: req.card,
            model: req.model,
            task: req.brief,
            timeout: Duration::from_secs(420),
            allocation: req.allocation_id,
            candidate: req.candidate,
            base: req.review_base,
            receipt: req.receipt,
            check_revision: req.check_revision,
            key,
            channel: Channel::new(request, ack),
        };
        // As a writing cook: no station file is read and no model reached before jstack's `go`.
        review.ready()?;
        station::candidate(
            &git,
            &review.workspace,
            &review.candidate,
            &AtomicBool::new(false),
        )?;
        Ok(review)
    }

    fn ready(&mut self) -> Result<()> {
        let answer = self
            .channel
            .ask(
                "ready",
                json!({"request": uuid()?, "allocation": self.allocation}),
                &AtomicBool::new(false),
            )?
            .ok_or("jstack closed the review channel before the cook began")?;
        match answer["verb"].as_str() {
            Some("go") => Ok(()),
            Some("stop") => Err(format!(
                "jstack stopped the reviewing cook before it began: {}",
                answer["reason"].as_str().unwrap_or("no reason given")
            )
            .into()),
            _ => Err("jstack answered ready with neither go nor stop".into()),
        }
    }

    /// Signs and sends one decision; jstack's answer, without any signature, is the model's tool result.
    pub fn verdict(&mut self, args: &VerdictArgs, cancelled: &AtomicBool) -> Result<Value> {
        if !matches!(
            args.verdict.as_str(),
            "passed" | "issues" | "inconclusive" | "withdrawn"
        ) {
            return Err("verdict must be passed, issues, inconclusive or withdrawn".into());
        }
        let request = uuid()?;
        let (decision, signature) = self.decision(&request, args)?;
        let mut answer = self
            .channel
            .ask(
                "decision",
                json!({"request": request, "decision": decision, "signature": signature}),
                cancelled,
            )?
            .ok_or("jstack closed the review channel; the decision was not sent")?;
        if let Some(fields) = answer.as_object_mut() {
            fields.remove("signature");
        }
        Ok(answer)
    }

    fn decision(&self, request: &str, args: &VerdictArgs) -> Result<(String, String)> {
        let decision = serde_json::to_string(&Decision {
            request,
            allocation: &self.allocation,
            candidate: &self.candidate,
            base: &self.base,
            check_revision: &self.check_revision,
            receipt: &self.receipt,
            verdict: &args.verdict,
            findings: &args.findings,
        })?;
        Ok((decision.clone(), sign(&self.key, &decision)))
    }
}

fn signing_key(seed: &str) -> Result<Ed25519KeyPair> {
    let bytes = seed.as_bytes();
    if bytes.len() != 64 || !bytes.iter().copied().all(hex) {
        return Err("The reviewer key is not a 64 hex Ed25519 seed".into());
    }
    let nibble = |b: u8| {
        if b.is_ascii_digit() {
            b - b'0'
        } else {
            b - b'a' + 10
        }
    };
    let seed: Vec<u8> = bytes
        .chunks(2)
        .map(|pair| nibble(pair[0]) << 4 | nibble(pair[1]))
        .collect();
    Ed25519KeyPair::from_seed_unchecked(&seed)
        .map_err(|_| "The reviewer key is not an Ed25519 seed".into())
}

fn sign(key: &Ed25519KeyPair, decision: &str) -> String {
    let mut message = Vec::with_capacity(PREFIX.len() + decision.len());
    message.extend_from_slice(PREFIX);
    message.extend_from_slice(decision.as_bytes());
    key.sign(&message)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{ED25519, KeyPair, UnparsedPublicKey};

    #[test]
    fn decision_is_signed_with_the_v3_prefix_in_contract_order() {
        let seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
        let key = signing_key(seed).unwrap();
        let public = key.public_key().as_ref().to_vec();
        let (out, input) = (
            File::open("/dev/null").unwrap(),
            File::open("/dev/null").unwrap(),
        );
        let review = Review {
            workspace: PathBuf::from("/private/tmp"),
            card: "C-1".into(),
            model: "m".into(),
            task: String::new(),
            timeout: Duration::from_secs(1),
            allocation: "a".into(),
            candidate: "c".into(),
            base: "b".into(),
            receipt: "r".into(),
            check_revision: "k".into(),
            key,
            channel: Channel::new(out, input),
        };
        let args = VerdictArgs {
            verdict: "passed".into(),
            findings: "none \"quoted\"".into(),
        };
        let (decision, signature) = review.decision("q", &args).unwrap();
        assert_eq!(
            decision,
            r#"{"request":"q","allocation":"a","candidate":"c","base":"b","check_revision":"k","receipt":"r","verdict":"passed","findings":"none \"quoted\""}"#
        );
        assert_eq!(signature.len(), 128);
        let signature: Vec<u8> = (0..64)
            .map(|i| u8::from_str_radix(&signature[2 * i..2 * i + 2], 16).unwrap())
            .collect();
        let mut message = b"jstack-review-decision-v3\0".to_vec();
        message.extend_from_slice(decision.as_bytes());
        let verifier = UnparsedPublicKey::new(&ED25519, &public);
        verifier.verify(&message, &signature).unwrap();
        assert!(verifier.verify(decision.as_bytes(), &signature).is_err());
        assert!(signing_key(&seed[..62]).is_err());
    }
}
