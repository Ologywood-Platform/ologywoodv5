import { useId } from 'react';
import { normalizeProducerRoles, PRODUCER_ROLE_OPTIONS, type ProducerRole } from '@shared/producerRoles';

interface ProducerRoleSelectorProps {
  value: ProducerRole[];
  onChange: (roles: ProducerRole[]) => void;
}

export default function ProducerRoleSelector({ value, onChange }: ProducerRoleSelectorProps) {
  const id = useId();
  const selectedRoles = normalizeProducerRoles(value);

  const toggleRole = (role: ProducerRole, checked: boolean) => {
    onChange(normalizeProducerRoles(
      checked ? [...selectedRoles, role] : selectedRoles.filter(selected => selected !== role)
    ));
  };

  return (
    <fieldset className="min-w-0 space-y-2" aria-describedby={`${id}-description`}>
      <legend className="text-sm font-medium">Producer specialties (optional)</legend>
      <p id={`${id}-description`} className="text-xs text-muted-foreground">
        Choose any that apply, including all three. These are separate from your profile type and genres. Leave them unchecked if you do not produce.
      </p>
      <div className="flex flex-wrap gap-2">
        {PRODUCER_ROLE_OPTIONS.map(option => {
          const checked = selectedRoles.includes(option.value);
          const inputId = `${id}-${option.value}`;
          return (
            <label
              key={option.value}
              htmlFor={inputId}
              className={`flex min-h-11 max-w-full flex-1 basis-[12rem] cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${checked ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'}`}
            >
              <input
                id={inputId}
                type="checkbox"
                value={option.value}
                checked={checked}
                onChange={event => toggleRole(option.value, event.target.checked)}
                className="h-4 w-4 shrink-0 rounded border-gray-300 accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              />
              <span className="min-w-0 break-words">{option.label}</span>
            </label>
          );
        })}
      </div>
      <a
        href="/help?article=producer-specialties"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-[44px] items-center rounded px-2 py-2 text-sm text-primary underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        How producer specialties work
      </a>
    </fieldset>
  );
}
