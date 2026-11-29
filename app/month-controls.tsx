import type Decimal from "decimal.js";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { adjacentMonth } from "../lib/monthly-analysis";

export function MonthStepper({ asOf, today, onChange }: { asOf: string; today: string; onChange: (date: string) => void }) {
  const [year, month] = asOf.split("-").map(Number);
  return <div className="month-switcher">
    <button className="icon-button" type="button" aria-label="上个月" disabled={asOf.startsWith("1900-01")}
      onClick={() => onChange(adjacentMonth(asOf, -1, today))}><ChevronLeft size={18} /></button>
    <strong>{year}年{month}月</strong>
    <button className="icon-button" type="button" aria-label="下个月" disabled={asOf.slice(0, 7) >= today.slice(0, 7)}
      onClick={() => onChange(adjacentMonth(asOf, 1, today))}><ChevronRight size={18} /></button>
  </div>;
}

type CalendarDay = { date: string; income: Decimal; expense: Decimal };
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];

export function CashCalendar({ days, firstWeekday, asOf, selectedDate, onSelect, format }: {
  days: CalendarDay[]; firstWeekday: number; asOf: string; selectedDate?: string;
  onSelect: (date: string) => void; format: (amount: Decimal) => string;
}) {
  return <div className="analysis-calendar" role="group" aria-label="按日期查看流水">
    {weekdays.map((day) => <span className="calendar-weekday" key={day}>周{day}</span>)}
    {Array.from({ length: firstWeekday }, (_, i) => <span key={`blank-${i}`} aria-hidden="true" />)}
    {days.map((day) => {
      const label = `${day.date}，支出 ${format(day.expense)}，收入 ${format(day.income)}`;
      return <button key={day.date} type="button" disabled={day.date > asOf}
        aria-pressed={day.date === selectedDate} title={label} aria-label={label} onClick={() => onSelect(day.date)}>
        <strong>{Number(day.date.slice(8))}</strong>
        {day.expense.gt(0) && <span className="amount-out">−{format(day.expense)}</span>}
        {day.income.gt(0) && <span className="amount-in">+{format(day.income)}</span>}
      </button>;
    })}
  </div>;
}
