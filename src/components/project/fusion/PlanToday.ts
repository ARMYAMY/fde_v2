import { useEffect, useState } from "react";
import { civilDay } from "./PlanModel";

export function usePlanToday() {
  const [today, setToday] = useState(() => civilDay(new Date()));
  useEffect(() => {
    const update = () => setToday(civilDay(new Date()));
    const timer = window.setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  return today;
}
