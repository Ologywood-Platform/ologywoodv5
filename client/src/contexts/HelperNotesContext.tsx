import { createContext, useContext, useState, useEffect, ReactNode } from 'react';

interface HelperNotesContextType {
  showHelperNotes: boolean;
  toggleHelperNotes: () => void;
}

const HelperNotesContext = createContext<HelperNotesContextType>({
  showHelperNotes: true,
  toggleHelperNotes: () => {},
});

export function HelperNotesProvider({ children }: { children: ReactNode }) {
  const [showHelperNotes, setShowHelperNotes] = useState(true);
  const [preferenceLoaded, setPreferenceLoaded] = useState(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('ologywood_helper_notes');
      if (stored !== null) setShowHelperNotes(stored === 'true');
    } catch {
      // Keep the deterministic default when storage is unavailable.
    }
    setPreferenceLoaded(true);
  }, []);

  useEffect(() => {
    if (!preferenceLoaded) return;
    try {
      localStorage.setItem('ologywood_helper_notes', String(showHelperNotes));
    } catch {
      // The preference remains usable without browser persistence.
    }
  }, [showHelperNotes, preferenceLoaded]);

  const toggleHelperNotes = () => setShowHelperNotes((prev) => !prev);

  return (
    <HelperNotesContext.Provider value={{ showHelperNotes, toggleHelperNotes }}>
      {children}
    </HelperNotesContext.Provider>
  );
}

export function useHelperNotes() {
  return useContext(HelperNotesContext);
}
