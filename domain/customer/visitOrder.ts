type VisitDates = {
  visitAt?: Date | null;
  createdAt?: Date | null;
};

export function validDate(value: Date | null | undefined): Date | null {
  return value && Number.isFinite(value.getTime()) ? value : null;
}

function timestamp(value: Date | null | undefined): number {
  return validDate(value)?.getTime() ?? Number.NEGATIVE_INFINITY;
}

// Match masterRead's visitAt / createdAt / id descending order, with invalid dates treated as missing.
export function compareVisitsByDate(a: VisitDates & { id: number }, b: VisitDates & { id: number }): number {
  const visitA = timestamp(a.visitAt);
  const visitB = timestamp(b.visitAt);
  if (visitA !== visitB) return visitB - visitA;
  const createdA = timestamp(a.createdAt);
  const createdB = timestamp(b.createdAt);
  if (createdA !== createdB) return createdB - createdA;
  return b.id - a.id;
}
