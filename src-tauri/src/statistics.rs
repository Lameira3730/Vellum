use crate::persistence::{Repository, database_error, now};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsBucket {
    pub date: String,
    pub start_at: i64,
    pub end_at: i64,
    pub week_start: String,
    pub month_start: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsRequest {
    pub space_id: Option<String>,
    pub buckets: Vec<StatisticsBucket>,
    pub history_buckets: Vec<StatisticsBucket>,
    pub comparison_buckets: Vec<StatisticsBucket>,
    pub as_of_date: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsBounds {
    pub first_session_at: Option<i64>,
    pub last_session_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActivityDay {
    pub date: String,
    pub active_duration: i64,
    pub session_count: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityGroup {
    pub period_start: String,
    pub active_duration: i64,
    pub session_count: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailySpaceActivity {
    pub date: String,
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub active_duration: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceDistribution {
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub active_duration: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodComparison {
    pub previous_duration: i64,
    pub change_duration: i64,
    pub change_percent: Option<f64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyStatistics {
    pub total_active_duration: i64,
    pub unallocated_active_duration: i64,
    pub daily_average: f64,
    pub session_count: usize,
    pub average_session_duration: f64,
    pub longest_session: i64,
    pub current_streak: usize,
    pub longest_streak: usize,
    pub most_productive_day: Option<String>,
    pub daily: Vec<ActivityDay>,
    pub daily_by_space: Vec<DailySpaceActivity>,
    pub weekly: Vec<ActivityGroup>,
    pub monthly: Vec<ActivityGroup>,
    pub by_space: Vec<SpaceDistribution>,
    pub heatmap: Vec<ActivityDay>,
    pub comparison: Option<PeriodComparison>,
}

#[derive(Clone)]
struct Session {
    id: String,
    space_id: Option<String>,
    space_name: Option<String>,
    start: i64,
    end: Option<i64>,
    active: i64,
}
#[derive(Clone)]
struct Segment {
    session_id: String,
    start: i64,
    end: i64,
}

impl Repository {
    pub fn study_statistics_bounds(
        &self,
        space_id: Option<String>,
    ) -> Result<StatisticsBounds, String> {
        let connection = self.connection()?;
        connection.query_row("SELECT MIN(started_at), MAX(COALESCE(ended_at, updated_at)) FROM study_sessions WHERE (?1 IS NULL OR space_id=?1)",params![space_id],|r|Ok(StatisticsBounds{first_session_at:r.get(0)?,last_session_at:r.get(1)?})).map_err(database_error)
    }
    pub fn study_statistics(&self, request: StatisticsRequest) -> Result<StudyStatistics, String> {
        validate_buckets(&request.buckets)?;
        validate_buckets(&request.history_buckets)?;
        validate_buckets(&request.comparison_buckets)?;
        let all_buckets = request
            .history_buckets
            .iter()
            .chain(request.buckets.iter())
            .chain(request.comparison_buckets.iter())
            .collect::<Vec<_>>();
        if all_buckets.is_empty() {
            return Ok(StudyStatistics {
                total_active_duration: 0,
                unallocated_active_duration: 0,
                daily_average: 0.0,
                session_count: 0,
                average_session_duration: 0.0,
                longest_session: 0,
                current_streak: 0,
                longest_streak: 0,
                most_productive_day: None,
                daily: vec![],
                daily_by_space: vec![],
                weekly: vec![],
                monthly: vec![],
                by_space: vec![],
                heatmap: vec![],
                comparison: None,
            });
        }
        let min = all_buckets.iter().map(|b| b.start_at).min().unwrap();
        let max = all_buckets.iter().map(|b| b.end_at).max().unwrap();
        let connection = self.connection()?;
        let current = now();
        let mut stmt = connection.prepare("SELECT id, space_id, space_name_snapshot, started_at, ended_at, active_duration FROM study_sessions WHERE started_at < ?1 AND COALESCE(ended_at, ?2) > ?3 AND (?4 IS NULL OR space_id = ?4)").map_err(database_error)?;
        let sessions = stmt
            .query_map(params![max, current, min, request.space_id], |r| {
                Ok(Session {
                    id: r.get(0)?,
                    space_id: r.get(1)?,
                    space_name: r.get(2)?,
                    start: r.get(3)?,
                    end: r.get(4)?,
                    active: r.get(5)?,
                })
            })
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)?;
        // An open interval is counted only through its persisted checkpoint. This avoids counting
        // time spent asleep or offline if the app has not yet observed a wake event.
        let mut seg_stmt = connection.prepare("SELECT g.session_id, g.started_at, MIN(COALESCE(g.ended_at, g.last_checkpoint_at), ?1) FROM study_session_segments g JOIN study_sessions s ON s.id=g.session_id WHERE g.started_at < ?1 AND COALESCE(g.ended_at, g.last_checkpoint_at) > ?2 AND (?3 IS NULL OR s.space_id = ?3)").map_err(database_error)?;
        let segments = seg_stmt
            .query_map(params![max, min, request.space_id], |r| {
                Ok(Segment {
                    session_id: r.get(0)?,
                    start: r.get(1)?,
                    end: r.get(2)?,
                })
            })
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)?;
        aggregate(&request, &sessions, &segments)
    }
}

fn validate_buckets(buckets: &[StatisticsBucket]) -> Result<(), String> {
    for b in buckets {
        if b.start_at <= 0
            || b.end_at <= b.start_at
            || b.date.is_empty()
            || b.week_start.is_empty()
            || b.month_start.is_empty()
        {
            return Err("Statistics date buckets are invalid.".into());
        }
    }
    Ok(())
}

fn aggregate(
    req: &StatisticsRequest,
    sessions: &[Session],
    segments: &[Segment],
) -> Result<StudyStatistics, String> {
    let active_ids = segments
        .iter()
        .map(|s| s.session_id.clone())
        .collect::<HashSet<_>>();
    let effective_sessions = sessions
        .iter()
        .filter(|s| s.active > 0 && !active_ids.contains(&s.id))
        .collect::<Vec<_>>();
    let mut daily = req
        .buckets
        .iter()
        .map(|b| {
            (
                b.date.clone(),
                ActivityDay {
                    date: b.date.clone(),
                    ..Default::default()
                },
            )
        })
        .collect::<BTreeMap<_, _>>();
    let mut history = req
        .history_buckets
        .iter()
        .map(|b| (b.date.clone(), 0i64))
        .collect::<BTreeMap<_, _>>();
    let mut counts = HashMap::<String, HashSet<String>>::new();
    let mut by_space = HashMap::<(Option<String>, Option<String>), i64>::new();
    let mut daily_by_space = HashMap::<(String, Option<String>, Option<String>), i64>::new();
    let mut total = 0;
    let mut unallocated = 0;
    let mut included = HashSet::new();
    let mut session_active = HashMap::<String, i64>::new();
    for seg in segments {
        let session = sessions.iter().find(|s| s.id == seg.session_id);
        let (space_id, space_name) = session
            .map(|s| (&s.space_id, &s.space_name))
            .unwrap_or((&None, &None));
        for b in &req.buckets {
            let overlap = (seg.end.min(b.end_at) - seg.start.max(b.start_at)).max(0);
            if overlap > 0 {
                if let Some(d) = daily.get_mut(&b.date) {
                    d.active_duration += overlap;
                    counts
                        .entry(b.date.clone())
                        .or_default()
                        .insert(seg.session_id.clone());
                    *daily_by_space
                        .entry((b.date.clone(), space_id.clone(), space_name.clone()))
                        .or_default() += overlap;
                }
                total += overlap;
                included.insert(seg.session_id.clone());
                *session_active.entry(seg.session_id.clone()).or_default() += overlap;
                *by_space
                    .entry((space_id.clone(), space_name.clone()))
                    .or_default() += overlap;
            }
        }
        for b in &req.history_buckets {
            let overlap = (seg.end.min(b.end_at) - seg.start.max(b.start_at)).max(0);
            if overlap > 0 {
                *history.entry(b.date.clone()).or_default() += overlap;
            }
        }
    }
    let selected_start = req.buckets.first().map(|b| b.start_at).unwrap_or(i64::MAX);
    let selected_end = req.buckets.last().map(|b| b.end_at).unwrap_or(0);
    for s in &effective_sessions {
        let effective_end = s.end.unwrap_or_else(now).min(selected_end);
        if s.start >= selected_start && effective_end <= selected_end {
            total += s.active;
            unallocated += s.active;
            included.insert(s.id.clone());
            *session_active.entry(s.id.clone()).or_default() += s.active;
            *by_space
                .entry((s.space_id.clone(), s.space_name.clone()))
                .or_default() += s.active;
            if let Some(b) = req
                .buckets
                .iter()
                .find(|b| s.start >= b.start_at && effective_end <= b.end_at)
            {
                if let Some(d) = daily.get_mut(&b.date) {
                    d.active_duration += s.active;
                    counts
                        .entry(b.date.clone())
                        .or_default()
                        .insert(s.id.clone());
                    *daily_by_space
                        .entry((b.date.clone(), s.space_id.clone(), s.space_name.clone()))
                        .or_default() += s.active;
                }
            }
        }
        let history_end = s.end.unwrap_or_else(now);
        if s.active > 0 {
            if let Some(b) = req
                .history_buckets
                .iter()
                .find(|b| s.start >= b.start_at && history_end <= b.end_at)
            {
                *history.entry(b.date.clone()).or_default() += s.active;
            }
        }
    }
    let longest = session_active.values().copied().max().unwrap_or(0);
    for (date, ids) in &counts {
        if let Some(d) = daily.get_mut(date) {
            d.session_count = ids.len();
        }
    }
    let daily_values = daily.into_values().collect::<Vec<_>>();
    let heatmap = history
        .iter()
        .map(|(date, active_duration)| ActivityDay {
            date: date.clone(),
            active_duration: *active_duration,
            session_count: 0,
        })
        .collect::<Vec<_>>();
    let mut weekly = aggregate_groups(&req.buckets, &daily_values, &counts, true);
    let monthly = aggregate_groups(&req.buckets, &daily_values, &counts, false);
    weekly.sort_by(|a, b| a.period_start.cmp(&b.period_start));
    let streak_values = history.values().copied().collect::<Vec<_>>();
    let longest_streak = streak_values
        .iter()
        .fold((0usize, 0usize), |(best, run), v| {
            if *v > 0 {
                (best.max(run + 1), run + 1)
            } else {
                (best, 0)
            }
        })
        .0;
    let active_today = history.get(&req.as_of_date).copied().unwrap_or(0) > 0;
    let yesterday = req
        .history_buckets
        .iter()
        .rev()
        .nth(1)
        .map(|b| b.date.as_str());
    let current_streak = if active_today {
        let mut n = 0;
        for v in history.values().rev() {
            if *v > 0 {
                n += 1
            } else {
                break;
            }
        }
        n
    } else if yesterday
        .filter(|day| history.get(*day).copied().unwrap_or(0) > 0)
        .is_some()
    {
        let mut n = 0;
        for v in history.values().rev().skip(1) {
            if *v > 0 {
                n += 1
            } else {
                break;
            }
        }
        n
    } else {
        0
    };
    let mut comp_total = 0;
    for seg in segments {
        for b in &req.comparison_buckets {
            comp_total += (seg.end.min(b.end_at) - seg.start.max(b.start_at)).max(0);
        }
    }
    for s in &effective_sessions {
        if req
            .comparison_buckets
            .first()
            .is_some_and(|b| s.start >= b.start_at)
            && req
                .comparison_buckets
                .last()
                .is_some_and(|b| s.end.unwrap_or_else(now) <= b.end_at)
        {
            comp_total += s.active;
        }
    }
    let comparison = if req.comparison_buckets.is_empty() {
        None
    } else {
        Some(PeriodComparison {
            previous_duration: comp_total,
            change_duration: total - comp_total,
            change_percent: if comp_total == 0 {
                None
            } else {
                Some((total - comp_total) as f64 * 100.0 / comp_total as f64)
            },
        })
    };
    let most_productive_day = daily_values
        .iter()
        .filter(|d| d.active_duration > 0)
        .max_by_key(|d| d.active_duration)
        .map(|d| d.date.clone());
    let by_space = by_space
        .into_iter()
        .map(
            |((space_id, space_name), active_duration)| SpaceDistribution {
                space_id,
                space_name,
                active_duration,
            },
        )
        .collect();
    let mut daily_by_space = daily_by_space
        .into_iter()
        .map(
            |((date, space_id, space_name), active_duration)| DailySpaceActivity {
                date,
                space_id,
                space_name,
                active_duration,
            },
        )
        .collect::<Vec<_>>();
    daily_by_space.sort_by(|a, b| {
        a.date
            .cmp(&b.date)
            .then_with(|| a.space_id.cmp(&b.space_id))
    });
    Ok(StudyStatistics {
        total_active_duration: total,
        unallocated_active_duration: unallocated,
        daily_average: if req.buckets.is_empty() {
            0.0
        } else {
            total as f64 / req.buckets.len() as f64
        },
        session_count: included.len(),
        average_session_duration: if included.is_empty() {
            0.0
        } else {
            total as f64 / included.len() as f64
        },
        longest_session: longest,
        current_streak,
        longest_streak,
        most_productive_day,
        daily: daily_values.clone(),
        daily_by_space,
        weekly,
        monthly,
        by_space,
        heatmap,
        comparison,
    })
}

fn aggregate_groups(
    buckets: &[StatisticsBucket],
    days: &[ActivityDay],
    session_ids: &HashMap<String, HashSet<String>>,
    weekly: bool,
) -> Vec<ActivityGroup> {
    let mut durations = BTreeMap::<String, i64>::new();
    let mut ids = BTreeMap::<String, HashSet<String>>::new();
    for b in buckets {
        let key = if weekly {
            &b.week_start
        } else {
            &b.month_start
        };
        let amount = days
            .iter()
            .find(|d| d.date == b.date)
            .map(|d| d.active_duration)
            .unwrap_or(0);
        *durations.entry(key.clone()).or_default() += amount;
        if let Some(day_ids) = session_ids.get(&b.date) {
            ids.entry(key.clone())
                .or_default()
                .extend(day_ids.iter().cloned());
        }
    }
    durations
        .into_iter()
        .map(|(period_start, active_duration)| ActivityGroup {
            session_count: ids.get(&period_start).map(HashSet::len).unwrap_or(0),
            period_start,
            active_duration,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn b(date: &str, start: i64, end: i64) -> StatisticsBucket {
        StatisticsBucket {
            date: date.into(),
            start_at: start,
            end_at: end,
            week_start: "2026-01-05".into(),
            month_start: "2026-01-01".into(),
        }
    }
    fn s(id: &str, start: i64, end: i64, active: i64) -> Session {
        Session {
            id: id.into(),
            space_id: Some("x".into()),
            space_name: Some("X".into()),
            start,
            end: Some(end),
            active,
        }
    }
    #[test]
    fn allocates_segments_over_midnight_and_empty_days() {
        let req = StatisticsRequest {
            space_id: None,
            buckets: vec![
                b("a", 0, 86400),
                b("b", 86400, 172800),
                b("c", 172800, 259200),
            ],
            history_buckets: vec![],
            comparison_buckets: vec![],
            as_of_date: "c".into(),
        };
        let out = aggregate(
            &req,
            &[s("x", 80000, 90000, 10000)],
            &[Segment {
                session_id: "x".into(),
                start: 80000,
                end: 90000,
            }],
        )
        .unwrap();
        assert_eq!(
            out.daily
                .iter()
                .map(|d| d.active_duration)
                .collect::<Vec<_>>(),
            vec![6400, 3600, 0]
        );
        assert_eq!(out.daily_average, 10000.0 / 3.0);
        assert_eq!(out.session_count, 1);
        assert_eq!(out.daily_by_space.len(), 2);
        assert_eq!(
            out.daily_by_space
                .iter()
                .map(|day| day.active_duration)
                .sum::<i64>(),
            10_000
        );
    }
    #[test]
    fn empty_dataset_has_zero_metrics() {
        let req = StatisticsRequest {
            space_id: None,
            buckets: vec![b("a", 0, 86400)],
            history_buckets: vec![b("a", 0, 86400)],
            comparison_buckets: vec![],
            as_of_date: "a".into(),
        };
        let out = aggregate(&req, &[], &[]).unwrap();
        assert_eq!(out.total_active_duration, 0);
        assert_eq!(out.current_streak, 0);
        assert_eq!(out.longest_streak, 0);
    }
    #[test]
    fn computes_streaks_and_previous_period() {
        let req = StatisticsRequest {
            space_id: None,
            buckets: vec![b("b", 86400, 172800)],
            history_buckets: vec![
                b("a", 0, 86400),
                b("b", 86400, 172800),
                b("c", 172800, 259200),
            ],
            comparison_buckets: vec![b("a", 0, 86400)],
            as_of_date: "b".into(),
        };
        let out = aggregate(
            &req,
            &[s("a", 100, 200, 30)],
            &[Segment {
                session_id: "a".into(),
                start: 100,
                end: 200,
            }],
        )
        .unwrap();
        assert_eq!(out.longest_streak, 1);
        assert_eq!(out.comparison.unwrap().previous_duration, 100);
    }
    #[test]
    fn legacy_cross_boundary_session_keeps_duration_unallocated() {
        let req = StatisticsRequest {
            space_id: None,
            buckets: vec![b("a", 100, 86400), b("b", 86400, 172800)],
            history_buckets: vec![],
            comparison_buckets: vec![],
            as_of_date: "b".into(),
        };
        let out = aggregate(&req, &[s("legacy", 200, 90000, 300)], &[]).unwrap();
        assert_eq!(out.total_active_duration, 300);
        assert_eq!(out.unallocated_active_duration, 300);
        assert_eq!(out.daily.iter().map(|d| d.active_duration).sum::<i64>(), 0);
    }
    #[test]
    fn ongoing_segment_is_clipped_to_requested_day_boundary() {
        let req = StatisticsRequest {
            space_id: None,
            buckets: vec![b("a", 100, 500)],
            history_buckets: vec![],
            comparison_buckets: vec![],
            as_of_date: "a".into(),
        };
        let out = aggregate(
            &req,
            &[s("ongoing", 100, 500, 400)],
            &[Segment {
                session_id: "ongoing".into(),
                start: 100,
                end: 350,
            }],
        )
        .unwrap();
        assert_eq!(out.total_active_duration, 250);
        assert_eq!(out.daily[0].active_duration, 250);
    }
}
