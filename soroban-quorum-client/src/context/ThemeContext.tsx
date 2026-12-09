import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemeMode = "light" | "dark";

export type AccentColorPresetId = "blue" | "emerald" | "violet" | "amber" | "rose";

export interface AccentColorPreset {
  id: AccentColorPresetId;
  label: string;
  primaryHex: string;
  hoverHex: string;
}

export const ACCENT_COLOR_PRESETS: readonly AccentColorPreset[] = [
  { id: "blue", label: "Trust Blue", primaryHex: "#1d4ed8", hoverHex: "#1e40af" },
  { id: "emerald", label: "Emerald", primaryHex: "#047857", hoverHex: "#065f46" },
  { id: "violet", label: "Violet", primaryHex: "#6d28d9", hoverHex: "#5b21b6" },
  { id: "amber", label: "Amber", primaryHex: "#b45309", hoverHex: "#92400e" },
  { id: "rose", label: "Crimson", primaryHex: "#be123c", hoverHex: "#9f1239" },
];

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function darkenHexColor(hexColor: string, amount = 24): string {
  if (!HEX_COLOR_PATTERN.test(hexColor)) {
    return hexColor;
  }
  const red = Math.max(0, parseInt(hexColor.slice(1, 3), 16) - amount);
  const green = Math.max(0, parseInt(hexColor.slice(3, 5), 16) - amount);
  const blue = Math.max(0, parseInt(hexColor.slice(5, 7), 16) - amount);
  return `#${red.toString(16).padStart(2, "0")}${green.toString(16).padStart(2, "0")}${blue
    .toString(16)
    .padStart(2, "0")}`;
}

export interface ThemeContextValue {
  themeMode: ThemeMode;
  accentPresetId: AccentColorPresetId | "custom";
  accentPrimaryHex: string;
  accentHoverHex: string;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  setAccentPreset: (presetId: AccentColorPresetId) => void;
  setCustomAccentColor: (hexColor: string) => void;
  resetTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  initialThemeMode?: ThemeMode;
  initialAccentPresetId?: AccentColorPresetId;
}

export function ThemeProvider({
  children,
  initialThemeMode = "light",
  initialAccentPresetId = "blue",
}: ThemeProviderProps) {
  const defaultPreset =
    ACCENT_COLOR_PRESETS.find((preset) => preset.id === initialAccentPresetId) ??
    ACCENT_COLOR_PRESETS[0];

  const [themeMode, setThemeModeState] = useState<ThemeMode>(initialThemeMode);
  const [accentPresetId, setAccentPresetId] = useState<AccentColorPresetId | "custom">(
    defaultPreset.id,
  );
  const [accentPrimaryHex, setAccentPrimaryHex] = useState<string>(defaultPreset.primaryHex);
  const [accentHoverHex, setAccentHoverHex] = useState<string>(defaultPreset.hoverHex);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const rootElement = document.documentElement;
    rootElement.setAttribute("data-theme", themeMode);
    rootElement.style.setProperty("--brand-primary", accentPrimaryHex);
    rootElement.style.setProperty("--brand-hover", accentHoverHex);
  }, [accentHoverHex, accentPrimaryHex, themeMode]);

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode);
  }, []);

  const toggleThemeMode = useCallback(() => {
    setThemeModeState((previousMode) => (previousMode === "light" ? "dark" : "light"));
  }, []);

  const setAccentPreset = useCallback((presetId: AccentColorPresetId) => {
    const matchedPreset = ACCENT_COLOR_PRESETS.find((preset) => preset.id === presetId);
    if (!matchedPreset) {
      return;
    }
    setAccentPresetId(matchedPreset.id);
    setAccentPrimaryHex(matchedPreset.primaryHex);
    setAccentHoverHex(matchedPreset.hoverHex);
  }, []);

  const setCustomAccentColor = useCallback((hexColor: string) => {
    const normalizedHex = hexColor.trim();
    if (!HEX_COLOR_PATTERN.test(normalizedHex)) {
      return;
    }
    setAccentPresetId("custom");
    setAccentPrimaryHex(normalizedHex);
    setAccentHoverHex(darkenHexColor(normalizedHex));
  }, []);

  const resetTheme = useCallback(() => {
    setThemeModeState("light");
    setAccentPresetId(defaultPreset.id);
    setAccentPrimaryHex(defaultPreset.primaryHex);
    setAccentHoverHex(defaultPreset.hoverHex);
  }, [defaultPreset.hoverHex, defaultPreset.id, defaultPreset.primaryHex]);

  const contextValue = useMemo<ThemeContextValue>(
    () => ({
      themeMode,
      accentPresetId,
      accentPrimaryHex,
      accentHoverHex,
      setThemeMode,
      toggleThemeMode,
      setAccentPreset,
      setCustomAccentColor,
      resetTheme,
    }),
    [
      accentHoverHex,
      accentPresetId,
      accentPrimaryHex,
      resetTheme,
      setAccentPreset,
      setCustomAccentColor,
      setThemeMode,
      themeMode,
      toggleThemeMode,
    ],
  );

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
}

export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

export function useTheme(): ThemeContextValue {
  const contextValue = useContext(ThemeContext);
  if (!contextValue) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return contextValue;
}
