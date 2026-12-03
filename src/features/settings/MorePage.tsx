import { Link } from 'react-router-dom';
import { ChevronRight, HardDrive, type LucideIcon } from 'lucide-react';
import { NAV, NAV_ORDER, RemindersIcon } from '../../app/nav';
import { useSettings } from '../../app/context';
import { PageHeader } from '../../ui/Basics';
import { t } from '../../i18n/de';

export default function MorePage() {
  const s = useSettings();
  const extra = [...NAV_ORDER, 'settings' as const].filter((k) => !s.mobileNav.includes(k));
  return (
    <div className="page">
      <PageHeader title={t.nav.more} />
      <ul className="list card card-flush more-list">
        {extra.map((k) => <MoreRow key={k} to={NAV[k].path} icon={NAV[k].icon} label={NAV[k].label} />)}
        <MoreRow to="/reminders" icon={RemindersIcon} label={t.nav.reminders} />
        <MoreRow to="/settings/backup" icon={HardDrive} label="Sicherung & Daten" />
      </ul>
      <p className="small muted" style={{ marginTop: 12 }}>Welche Bereiche unten in der Leiste erscheinen, legst du unter <Link to="/settings">Einstellungen</Link> fest.</p>
    </div>
  );
}

function MoreRow({ to, icon: I, label }: { to: string; icon: LucideIcon; label: string }) {
  return (
    <li className="list-row clickable">
      <Link to={to} className="more-link">
        <span className="more-icon" aria-hidden><I size={17} /></span>
        <span className="more-label">{label}</span>
        <ChevronRight size={18} className="more-chevron" aria-hidden />
      </Link>
    </li>
  );
}
