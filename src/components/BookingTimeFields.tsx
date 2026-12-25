"use client";

import { useEffect, useRef, useState } from "react";
import { durationMinutes, formatDuration, formatTimeRange, generateTimeOptions } from "@/lib/date";

type Props = {
  starts: string[];
  maxMinutes: Record<string, number>;
  initialStart?: string;
  initialEnd?: string;
  changing?: boolean;
  ongoingEnds?: string[];
};

export default function BookingTimeFields({ starts, maxMinutes, initialStart = "", initialEnd = "", changing = false, ongoingEnds = [] }: Props) {
  const [start, setStart] = useState(starts.includes(initialStart) ? initialStart : "");
  const [end, setEnd] = useState(initialEnd);
  const startField = useRef<HTMLSelectElement>(null);
  const endField = useRef<HTMLSelectElement>(null);
  // On a slow connection both native selects can be used before hydration.
  useEffect(() => {
    if (startField.current && endField.current) {
      setStart(startField.current.value);
      setEnd(endField.current.value);
    }
  }, []);
  const startId = changing ? "newStartTime" : "startTime";
  const endId = changing ? "newEndTime" : "endTime";
  const ends = (value: string) => {
    if (!value) return generateTimeOptions();
    const options = value === initialStart && ongoingEnds.length ? ongoingEnds : generateTimeOptions();
    const duration = (time: string) => durationMinutes(value, time);
    return options.filter(time => time !== value && duration(time) <= maxMinutes[value])
      .sort((a, b) => duration(a) - duration(b));
  };
  const choices = ends(start);
  const selectedEnd = choices.includes(end) && end !== start ? end : "";
  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={startId} className="field-label">{changing && "新しい"}開始時刻</label>
          <select
            ref={startField} id={startId} name={startId} className="field-input" aria-describedby="time-preview" required value={start}
            onChange={event => {
              const next = event.target.value;
              setStart(next);
              if (next === end || !ends(next).includes(end)) setEnd("");
            }}
          >
            <option value="" disabled>選択</option>
            {starts.map(time => <option key={time} value={time}>{time}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={endId} className="field-label">{changing && "新しい"}終了時刻</label>
          <select
            ref={endField} id={endId} name={endId} className="field-input" aria-describedby="time-preview" required value={selectedEnd}
            onChange={event => setEnd(event.target.value)}
          >
            <option value="" disabled>選択</option>
            {choices.map(time => (
              <option key={time} value={time}>{time < start ? "翌日 " : ""}{time}</option>
            ))}
          </select>
        </div>
      </div>
      <p id="time-preview" aria-live="polite" className="mt-3 rounded-xl bg-blue-50 px-3 py-3 text-sm text-blue-900">
        {start && selectedEnd
          ? <strong>{formatTimeRange(start, selectedEnd)}（{formatDuration(start, selectedEnd)}）</strong>
          : start ? "終了時刻をお選びください。日をまたぐ時刻には「翌日」と表示されます。"
            : "開始時刻を選ぶと、予約できる終了時刻が表示されます。"}
      </p>
    </div>
  );
}
