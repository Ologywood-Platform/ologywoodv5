import { Button } from "@/components/ui/button";
import { useState, useEffect } from "react";

interface StickyBookingBarProps {
  artistName: string;
  onBookClick: () => void;
  /** Ref to the hero section element — bar appears after scrolling past it */
  heroRef: React.RefObject<HTMLElement | null>;
}

export function StickyBookingBar({
  artistName,
  onBookClick,
  heroRef,
}: StickyBookingBarProps) {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      if (!heroRef.current) return;
      setIsVisible(heroRef.current.getBoundingClientRect().bottom < 0);
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener("scroll", handleScroll);
  }, [heroRef]);

  return (
    <div
      className={`fixed bottom-0 left-0 right-0 z-[55] sm:hidden transition-transform duration-300 ease-in-out ${isVisible ? "translate-y-0" : "translate-y-full"}`}
    >
      <div className="bg-background/95 backdrop-blur-md border-t shadow-[0_-4px_12px_rgba(0,0,0,0.1)] px-4 py-3 safe-area-bottom">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold truncate">{artistName}</p>
            <p className="text-xs text-muted-foreground">
              Request booking details and pricing
            </p>
          </div>
          <Button size="default" onClick={onBookClick} className="shrink-0">
            Request Booking
          </Button>
        </div>
      </div>
    </div>
  );
}
