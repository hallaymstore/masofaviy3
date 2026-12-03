import { query } from '../db/pool.js';

export interface StudentGpaSummary {
  totalGrades: number;
  avgPercent: number;
  gpa5: number;
  gpa4: number;
  byControl: {
    currentAvg: number;
    midtermAvg: number;
    finalAvg: number;
    todayCount: number;
    todayAvg: number;
  };
  bySubject: Array<{
    subjectId: number;
    subjectName: string;
    credits: number;
    avgPercent: number;
    gradePoint5: number;
    entries: number;
  }>;
}

export function percentToGpa5(pct: number): number {
  if (pct >= 86) return 5.0;
  if (pct >= 71) return 4.0;
  if (pct >= 56) return 3.0;
  if (pct > 0) return 2.0;
  return 0;
}

export function percentToGpa4(pct: number): number {
  if (pct >= 90) return 4.0;
  if (pct >= 80) return 3.5;
  if (pct >= 70) return 3.0;
  if (pct >= 60) return 2.5;
  if (pct >= 55) return 2.0;
  if (pct > 0) return 1.0;
  return 0;
}

export async function computeStudentGpaSummary(studentId: number): Promise<StudentGpaSummary> {
  const [bySubjRes, ctrlRes] = await Promise.all([
    query<{
      subject_id: number;
      subject_name: string;
      credits: string;
      avg_pct: string;
      entries: string;
    }>(
      `SELECT sub.id AS subject_id, sub.name AS subject_name, sub.credits::text,
              ROUND(AVG(100.0 * gr.score / NULLIF(gr.max_score, 0)), 2)::text AS avg_pct,
              COUNT(*)::text AS entries
       FROM grades gr
       JOIN subjects sub ON sub.id = gr.subject_id
       WHERE gr.student_id = $1
       GROUP BY sub.id, sub.name, sub.credits
       ORDER BY sub.name`,
      [studentId]
    ),
    query<{
      total_cnt: string;
      cur_avg: string;
      mid_avg: string;
      fin_avg: string;
      today_cnt: string;
      today_avg: string;
    }>(
      `SELECT
         COUNT(*)::text AS total_cnt,
         COALESCE(ROUND(AVG(100.0 * score / NULLIF(max_score, 0)) FILTER (WHERE control_type='current'), 1), 0)::text AS cur_avg,
         COALESCE(ROUND(AVG(100.0 * score / NULLIF(max_score, 0)) FILTER (WHERE control_type='midterm'), 1), 0)::text AS mid_avg,
         COALESCE(ROUND(AVG(100.0 * score / NULLIF(max_score, 0)) FILTER (WHERE control_type='final'), 1), 0)::text AS fin_avg,
         COUNT(*) FILTER (WHERE COALESCE(graded_at, CASE WHEN source_type <> 'hemis_sync' THEN created_at END) >= CURRENT_DATE)::text AS today_cnt,
         COALESCE(ROUND(AVG(100.0 * score / NULLIF(max_score, 0)) FILTER (WHERE COALESCE(graded_at, CASE WHEN source_type <> 'hemis_sync' THEN created_at END) >= CURRENT_DATE), 1), 0)::text AS today_avg
       FROM grades WHERE student_id = $1`,
      [studentId]
    )
  ]);

  let weightedSum5 = 0;
  let weightedSum4 = 0;
  let weightedPct = 0;
  let creditSum = 0;

  const bySubject = bySubjRes.rows.map((r) => {
    const credits = Math.max(1, Number(r.credits) || 4);
    const avgPercent = Number(r.avg_pct) || 0;
    const g5 = percentToGpa5(avgPercent);
    const g4 = percentToGpa4(avgPercent);
    weightedSum5 += g5 * credits;
    weightedSum4 += g4 * credits;
    weightedPct += avgPercent * credits;
    creditSum += credits;
    return {
      subjectId: r.subject_id,
      subjectName: r.subject_name,
      credits,
      avgPercent,
      gradePoint5: g5,
      entries: Number(r.entries)
    };
  });

  const cr = ctrlRes.rows[0];
  return {
    totalGrades: Number(cr?.total_cnt || 0),
    avgPercent: creditSum > 0 ? Number((weightedPct / creditSum).toFixed(1)) : 0,
    gpa5: creditSum > 0 ? Number((weightedSum5 / creditSum).toFixed(2)) : 0,
    gpa4: creditSum > 0 ? Number((weightedSum4 / creditSum).toFixed(2)) : 0,
    byControl: {
      currentAvg: Number(cr?.cur_avg || 0),
      midtermAvg: Number(cr?.mid_avg || 0),
      finalAvg: Number(cr?.fin_avg || 0),
      todayCount: Number(cr?.today_cnt || 0),
      todayAvg: Number(cr?.today_avg || 0)
    },
    bySubject
  };
}
