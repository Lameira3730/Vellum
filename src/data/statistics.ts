import { invoke } from "./persistenceInvoke.ts";

export type StatisticsPeriod = "today" | "thisWeek" | "thisMonth" | "thisYear" | "allTime" | "custom";
export type StatisticsBucket = { date: string; startAt: number; endAt: number; weekStart: string; monthStart: string };
export type ActivityDay = { date: string; activeDuration: number; sessionCount: number };
export type ActivityGroup = { periodStart: string; activeDuration: number; sessionCount: number };
export type DailySpaceActivity = { date: string; spaceId: string | null; spaceName: string | null; activeDuration: number };
export type SpaceDistribution = { spaceId: string | null; spaceName: string | null; activeDuration: number };
export type PeriodComparison = { previousDuration: number; changeDuration: number; changePercent: number | null };
export type StudyStatistics = {
  totalActiveDuration: number; unallocatedActiveDuration: number; dailyAverage: number;
  sessionCount: number; averageSessionDuration: number; longestSession: number;
  currentStreak: number; longestStreak: number; mostProductiveDay: string | null;
  daily: ActivityDay[]; dailyBySpace: DailySpaceActivity[]; weekly: ActivityGroup[]; monthly: ActivityGroup[];
  bySpace: SpaceDistribution[]; heatmap: ActivityDay[]; comparison: PeriodComparison | null;
};
export type StudyStatisticsOptions = { period: StatisticsPeriod; spaceId?: string | null; customStart?: Date; customEnd?: Date; now?: Date };
type Bounds = { firstSessionAt: number | null; lastSessionAt: number | null };

const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
const localDay = (date: Date) => new Date(date.getFullYear(),date.getMonth(),date.getDate());
const addDays = (date: Date,n: number) => { const result=localDay(date); result.setDate(result.getDate()+n); return result; };
const monday = (date: Date) => addDays(date,-((date.getDay()+6)%7));
const dayStart = (date: Date) => Math.floor(localDay(date).getTime()/1000);
function bucketsBetween(start: Date,end: Date): StatisticsBucket[] { const result:StatisticsBucket[]=[]; for(let date=localDay(start);date<=localDay(end);date=addDays(date,1)){ const week=monday(date); result.push({date:dateKey(date),startAt:dayStart(date),endAt:Math.floor(addDays(date,1).getTime()/1000),weekStart:dateKey(week),monthStart:`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-01`}); } return result; }
function startFor(period:StatisticsPeriod,now:Date,customStart?:Date):Date { if(period==="today")return localDay(now); if(period==="thisWeek")return monday(now); if(period==="thisMonth")return new Date(now.getFullYear(),now.getMonth(),1); if(period==="thisYear")return new Date(now.getFullYear(),0,1); return localDay(customStart??now); }
function previousBuckets(period:StatisticsPeriod,current:StatisticsBucket[]):StatisticsBucket[] { if(period==="allTime"||!current.length)return []; const first=new Date(`${current[0].date}T12:00:00`); const count=current.length; const prevEnd=addDays(first,-1); const prevStart=addDays(prevEnd,-(count-1)); return bucketsBetween(prevStart,prevEnd); }

/** Local, offline statistics facade. Calendar boundaries are generated in the user's local zone, including DST. */
export const statisticsService = {
  async get(options:StudyStatisticsOptions):Promise<StudyStatistics> {
    const now=options.now??new Date();
    const bounds=await invoke<Bounds>("get_study_statistics_bounds",{spaceId:options.spaceId??null});
    let start:Date;
    if(options.period==="allTime"&&bounds?.firstSessionAt){start=localDay(new Date(bounds.firstSessionAt*1000));}
    else start=startFor(options.period,now,options.customStart);
    const end=options.period==="custom"?localDay(options.customEnd??now):localDay(now);
    if(end<start)throw new Error("Statistics end date must be on or after its start date.");
    const selected=bucketsBetween(start,end);
    const comparison=previousBuckets(options.period,selected);
    const historyStart=bounds?.firstSessionAt?localDay(new Date(bounds.firstSessionAt*1000)):start;
    const history=bucketsBetween(historyStart,now);
    return invoke<StudyStatistics>("get_study_statistics",{request:{spaceId:options.spaceId??null,buckets:selected,historyBuckets:history,comparisonBuckets:comparison,asOfDate:dateKey(now)}});
  },
};
