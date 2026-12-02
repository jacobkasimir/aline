import { Activity, Apple, Bed, Bike, BookOpen, Brain, Briefcase, Circle, Coffee, Droplet, Dumbbell, Footprints, GraduationCap, Heart, Home, Languages, Leaf, Moon, Music, PenLine, Pill, Smile, Sparkles, Sun, Timer, Utensils, Wallet, type LucideIcon } from 'lucide-react';

/** Curated habit icon set (no emojis as primary icons). */
export const HABIT_ICONS: Record<string, LucideIcon> = {
  circle: Circle, droplet: Droplet, leaf: Leaf, 'book-open': BookOpen, dumbbell: Dumbbell, 'graduation-cap': GraduationCap, footprints: Footprints,
  bed: Bed, moon: Moon, sun: Sun, heart: Heart, brain: Brain, activity: Activity, bike: Bike, apple: Apple, utensils: Utensils, coffee: Coffee,
  pill: Pill, languages: Languages, 'pen-line': PenLine, music: Music, home: Home, briefcase: Briefcase, wallet: Wallet, smile: Smile, sparkles: Sparkles, timer: Timer,
};

export const HABIT_COLORS = ['#5b5bd6', '#24735a', '#8a5a12', '#b42335', '#0f766e', '#8e3b8a', '#475569'];

export function HabitIcon({ name, color, size = 18 }: { name: string; color?: string; size?: number }) {
  const I = HABIT_ICONS[name] ?? Circle;
  return (
    <span className="habit-icon" style={color ? { color, background: `color-mix(in srgb, ${color} 12%, var(--surface))` } : undefined} aria-hidden>
      <I size={size} />
    </span>
  );
}
