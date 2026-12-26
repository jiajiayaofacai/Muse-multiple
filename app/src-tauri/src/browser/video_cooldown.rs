//! Per-account video channel cooldowns (7-day weekly limit, rolling 24h limit, region limit).
//! Video cooldowns never affect chat or image generation.
use super::model::VideoCooldown;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::Path};

const FILE_NAME: &str = "video-cooldown.json";
const MAX_BYTES: usize = 65_536;
const DAY_MS: u64 = 86_400_000;
const MIN_COOLDOWN_MS: u64 = 30 * 60_000;
const MAX_24H_COOLDOWN_MS: u64 = 6 * 3_600_000;
const WEEKLY_COOLDOWN_MS: u64 = 7 * DAY_MS;
const REGION_COOLDOWN_MS: u64 = 12 * 3_600_000;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountVideoState {
    #[serde(default)]
    pub timestamps_24h: Vec<u64>,
    #[serde(default)]
    pub cooldown_until: Option<u64>,
    #[serde(default)]
    pub cooldown_kind: String,
    #[serde(default)]
    pub cooldown_reason: Option<String>,
    #[serde(default)]
    pub streak: u8,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoCooldownStore {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub accounts: HashMap<String, AccountVideoState>,
}

impl VideoCooldownStore {
    pub(crate) fn load(root: &Path) -> Self {
        let path = root.join(FILE_NAME);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return Self {
                version: 1,
                accounts: HashMap::new(),
            };
        };
        if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
            return Self {
                version: 1,
                accounts: HashMap::new(),
            };
        }
        fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(|store| store.version == 1)
            .unwrap_or(Self {
                version: 1,
                accounts: HashMap::new(),
            })
    }

    pub(crate) fn save(&self, root: &Path) -> std::io::Result<()> {
        let mut copy = self.clone();
        copy.version = 1;
        let bytes = serde_json::to_vec_pretty(&copy)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        if bytes.len() > MAX_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "video cooldown store exceeds limit",
            ));
        }
        let tmp = root.join(format!("{FILE_NAME}.tmp"));
        fs::write(&tmp, bytes)?;
        fs::rename(tmp, root.join(FILE_NAME))
    }

    fn prune_24h(state: &mut AccountVideoState, now: u64) {
        let cutoff = now.saturating_sub(DAY_MS);
        state
            .timestamps_24h
            .retain(|ts| *ts >= cutoff && *ts <= now);
    }

    pub(crate) fn view(&self, account_id: &str, now: u64) -> VideoCooldown {
        let Some(state) = self.accounts.get(account_id) else {
            return VideoCooldown {
                active: false,
                until: None,
                reason: None,
                kind: "none".into(),
                count24h: 0,
            };
        };
        let cutoff = now.saturating_sub(DAY_MS);
        let count24h = state
            .timestamps_24h
            .iter()
            .filter(|ts| **ts >= cutoff && **ts <= now)
            .count();
        let active = state.cooldown_until.is_some_and(|until| until > now);
        VideoCooldown {
            active,
            until: active.then_some(state.cooldown_until).flatten(),
            reason: active.then(|| state.cooldown_reason.clone()).flatten(),
            kind: if active {
                if state.cooldown_kind.is_empty() {
                    "rolling24h".into()
                } else {
                    state.cooldown_kind.clone()
                }
            } else {
                "none".into()
            },
            count24h,
        }
    }

    pub(crate) fn is_cooling(&self, account_id: &str, now: u64) -> bool {
        self.accounts
            .get(account_id)
            .and_then(|s| s.cooldown_until)
            .is_some_and(|until| until > now)
    }

    #[cfg(test)]
    pub(crate) fn count_24h(&self, account_id: &str, now: u64) -> usize {
        self.view(account_id, now).count24h
    }

    pub(crate) fn record_success(&mut self, account_id: &str, now: u64) {
        let state = self.accounts.entry(account_id.to_owned()).or_default();
        Self::prune_24h(state, now);
        state.timestamps_24h.push(now);
        if state.timestamps_24h.len() > 100 {
            let drain = state.timestamps_24h.len() - 100;
            state.timestamps_24h.drain(0..drain);
        }
        state.cooldown_until = None;
        state.cooldown_kind.clear();
        state.cooldown_reason = None;
        state.streak = 0;
    }

    pub(crate) fn mark_cooldown(
        &mut self,
        account_id: &str,
        kind: &str,
        reason: &str,
        weekly_reset_at: Option<u64>,
        now: u64,
    ) -> u64 {
        let state = self.accounts.entry(account_id.to_owned()).or_default();
        Self::prune_24h(state, now);
        let until = match kind {
            "region" => now.saturating_add(REGION_COOLDOWN_MS),
            "weekly" => {
                let capped = weekly_reset_at
                    .filter(|reset| *reset > now)
                    .map(|reset| reset.min(now.saturating_add(WEEKLY_COOLDOWN_MS)))
                    .unwrap_or_else(|| now.saturating_add(WEEKLY_COOLDOWN_MS));
                capped.max(now.saturating_add(MIN_COOLDOWN_MS))
            }
            _ => {
                state.streak = state.streak.saturating_add(1);
                let step =
                    MIN_COOLDOWN_MS.saturating_mul(1_u64 << state.streak.min(4).saturating_sub(1));
                let rolling_wake = state
                    .timestamps_24h
                    .iter()
                    .copied()
                    .min()
                    .map(|oldest| oldest.saturating_add(DAY_MS));
                let candidate = rolling_wake
                    .filter(|w| *w > now)
                    .unwrap_or(now.saturating_add(step));
                candidate.clamp(
                    now.saturating_add(MIN_COOLDOWN_MS),
                    now.saturating_add(MAX_24H_COOLDOWN_MS),
                )
            }
        };
        state.cooldown_until = Some(until);
        state.cooldown_kind = match kind {
            "region" | "weekly" => kind.into(),
            _ => "rolling24h".into(),
        };
        state.cooldown_reason = Some(reason.chars().take(160).collect());
        until
    }

    pub(crate) fn clear(&mut self, account_id: &str) -> bool {
        let Some(state) = self.accounts.get_mut(account_id) else {
            return false;
        };
        let had = state.cooldown_until.is_some();
        state.cooldown_until = None;
        state.cooldown_kind.clear();
        state.cooldown_reason = None;
        state.streak = 0;
        had
    }

    pub(crate) fn clear_region_cooldown(&mut self, account_id: &str) -> bool {
        let Some(state) = self.accounts.get_mut(account_id) else {
            return false;
        };
        if state.cooldown_kind == "region" {
            state.cooldown_until = None;
            state.cooldown_kind.clear();
            state.cooldown_reason = None;
            true
        } else {
            false
        }
    }

    pub(crate) fn remove_account(&mut self, account_id: &str) {
        self.accounts.remove(account_id);
    }

    pub(crate) fn earliest_recovery(&self, account_ids: &[String], now: u64) -> Option<u64> {
        account_ids
            .iter()
            .filter_map(|id| self.view(id, now).until)
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolling_weekly_and_region_cooldowns_behave_independently() {
        let mut store = VideoCooldownStore::default();
        let now = 1_000_000_000;
        store.record_success("acc-a", now - 10_000);
        assert_eq!(store.count_24h("acc-a", now), 1);
        assert!(!store.is_cooling("acc-a", now));

        let until_24h = store.mark_cooldown("acc-a", "rolling24h", "24h limit", None, now);
        assert!(until_24h >= now + MIN_COOLDOWN_MS && until_24h <= now + MAX_24H_COOLDOWN_MS);
        assert!(store.is_cooling("acc-a", now));
        assert_eq!(store.view("acc-a", now).kind, "rolling24h");

        assert!(store.clear("acc-a"));
        assert!(!store.is_cooling("acc-a", now));

        let until_week = store.mark_cooldown("acc-b", "weekly", "past 7 days", None, now);
        assert_eq!(until_week, now + WEEKLY_COOLDOWN_MS);
        assert_eq!(store.view("acc-b", now).kind, "weekly");

        let until_region = store.mark_cooldown("acc-c", "region", "region unsupported", None, now);
        assert_eq!(until_region, now + REGION_COOLDOWN_MS);
        assert!(store.clear_region_cooldown("acc-c"));
        assert!(!store.is_cooling("acc-c", now));
    }
}
