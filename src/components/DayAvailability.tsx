import Link from "next/link";
import { generateTimeOptions, TIME_STEP_MINUTES } from "@/lib/date";

type Props = { date: string; starts: string[]; bufferMinutes: number };

export default function DayAvailability({ date, starts, bufferMinutes }: Props) {
  const slots = generateTimeOptions();
  const open = new Set(starts);
  const windows: { start: string; end: string }[] = [];
  for (const [index, time] of slots.entries()) {
    if (!open.has(time)) continue;
    const end = slots[index + 1] ?? "24:00";
    const previous = windows.at(-1);
    if (previous?.end === time) previous.end = end;
    else windows.push({ start: time, end });
  }

  return (
    <section aria-labelledby="available-heading" className="surface mb-6 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="available-heading" className="section-title">予約できる時間帯</h2>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800">
          <span className="size-2.5 rounded-sm bg-teal-600" />空き（{TIME_STEP_MINUTES}分単位）
        </span>
      </div>
      <div aria-hidden="true" className="mt-4">
        <div className="flex overflow-hidden rounded-md bg-slate-100">
          {slots.map((time, index) => (
            <span key={time} className={`h-6 flex-1 ${index % 2 === 0 ? "border-l border-white" : ""} ${open.has(time) ? "bg-teal-600" : "bg-slate-200"}`} />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs tabular-nums text-slate-600">
          {[0, 6, 12, 18, 24].map(hour => <span key={hour}>{hour}時</span>)}
        </div>
      </div>
      {bufferMinutes > 0 && (
        <p className="mt-3 text-sm leading-6 text-slate-600">予定の前後各{bufferMinutes}分は、移動時間として空けています。</p>
      )}
      {windows.length ? (
        <>
          <p className="mt-2 text-sm text-slate-600">時間帯を選ぶと、開始時刻が入ります。次の画面で変更できます。</p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {windows.map(({ start, end }) => (
              <li key={start}>
                <Link
                  href={`/book?date=${date}&start=${start}`}
                  className="flex min-h-14 items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 font-semibold tabular-nums text-teal-950 hover:bg-teal-100"
                >
                  <span>{start}〜{end}</span>
                  <span className="text-sm text-teal-800">選択 <span aria-hidden="true">→</span></span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-3 text-sm font-medium text-slate-700">この日は予約できる空きがありません。別の日をお選びください。</p>
      )}
    </section>
  );
}
