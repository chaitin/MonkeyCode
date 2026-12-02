import { Info } from "lucide-react";
import { Tooltip } from "radix-ui";
import { useRef, useState } from "react";

export default function PricingInfo({ label, description }: { label: string; description: string }) {
  const [open, setOpen] = useState(false);
  const openBeforePress = useRef(false);

  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root open={open} onOpenChange={setOpen}>
        <Tooltip.Trigger asChild>
          <button type="button" className="pricing-info-trigger" aria-label={label}
            onPointerDown={() => { openBeforePress.current = open; }}
            onClick={(event) => {
              event.preventDefault();
              setOpen(event.detail === 0 || !openBeforePress.current);
            }}>
            <Info size={16} aria-hidden="true" />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="pricing-info-tooltip" side="top" sideOffset={5} collisionPadding={12}>
            <span dir="auto">{description}</span>
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
