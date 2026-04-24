import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const formatPlanLoad = (planLoad: string | number | null | undefined): string => {
  if (!planLoad) return '';
  if (typeof planLoad === 'number') {
    const totalSeconds = Math.round(planLoad * 24 * 60 * 60);
    const hours = Math.floor(totalSeconds / 3600) % 24;
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }
  
  const s = String(planLoad);
  // Match "tour-52" from "tour-52-ST402D-2026-03-25-edXl"
  const tourMatch = s.match(/tour-(\d+)/i);
  if (tourMatch) return tourMatch[1];
  
  return s;
};

export const excelSerialToDate = (serial: number): string => {
  if (isNaN(serial)) return '';
  const date = new Date((serial - 25569) * 86400 * 1000);
  if (isNaN(date.getTime())) return '';
  return date.toISOString().split('T')[0].replace(/-/g, '/');
};

export const formatDate = (isoString: string | null) => {
  if (!isoString) return "";
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isoString;
    return date.toISOString().split('T')[0].replace(/-/g, '/');
  } catch {
    return isoString;
  }
};
