import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { getProducerRoleLabels } from '@shared/producerRoles';

interface ProducerRoleBadgesProps {
  producerRoles?: unknown;
  className?: string;
}

/** Public specialties only: legacy or malformed values never imply a producer role. */
export function ProducerRoleBadges({ producerRoles, className }: ProducerRoleBadgesProps) {
  const labels = getProducerRoleLabels(producerRoles);
  if (!labels.length) return null;

  return (
    <div aria-label="Producer specialties" className={cn('flex flex-wrap gap-1.5 min-w-0', className)}>
      {labels.map(label => (
        <Badge key={label} variant="outline" className="max-w-full whitespace-normal text-left leading-snug">
          {label}
        </Badge>
      ))}
    </div>
  );
}
