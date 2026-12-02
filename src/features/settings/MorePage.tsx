import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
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
      <ul className="list card card-flush">
        {extra.map((k) => {
          const I = NAV[k].icon;
          return <li key={k} className="list-row clickable"><Link to={NAV[k].path} className="row" style={{ flex: 1, color: 'inherit', textDecoration: 'none', minHeight: 44 }}><I size={18} /> <span style={{ flex: 1 }}>{NAV[k].label}</span><ChevronRight size={16} color="var(--text-tertiary)" /></Link></li>;
        })}
        <li className="list-row clickable"><Link to="/reminders" className="row" style={{ flex: 1, color: 'inherit', textDecoration: 'none', minHeight: 44 }}><RemindersIcon size={18} /> <span style={{ flex: 1 }}>{t.nav.reminders}</span><ChevronRight size={16} color="var(--text-tertiary)" /></Link></li>
        <li className="list-row clickable"><Link to="/settings/backup" className="row" style={{ flex: 1, color: 'inherit', textDecoration: 'none', minHeight: 44 }}><span style={{ width: 18 }} /> <span style={{ flex: 1 }}>Sicherung & Daten</span><ChevronRight size={16} color="var(--text-tertiary)" /></Link></li>
      </ul>
      <p className="small muted" style={{ marginTop: 12 }}>Welche Bereiche unten in der Leiste erscheinen, legst du unter <Link to="/settings">Einstellungen</Link> fest.</p>
    </div>
  );
}
