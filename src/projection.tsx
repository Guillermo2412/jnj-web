import { useEffect, useState } from 'react';
import { api, ApiError, errorText } from './http';

type Choice = { id: string; fullName: string | null };
type Slide = Choice & { department: string | null; municipality: string | null; parish: string | null; phrase: string | null };
type Turn = { id: string; title: string };
type NameMode = 'full' | 'first' | 'photo';

function shuffled(items: Choice[]) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function Projection() {
  const [choices, setChoices] = useState<Choice[]>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [turn, setTurn] = useState('');
  const [reload, setReload] = useState(0);
  const [configuring, setConfiguring] = useState(false);
  const [index, setIndex] = useState(0);
  const [photo, setPhoto] = useState<Slide>();
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [showPhrases, setShowPhrases] = useState(false);
  const [seconds, setSeconds] = useState(5);
  const [mode, setMode] = useState<NameMode>('full');
  const playlist = choices ?? [];
  const currentId = playlist[index % (playlist.length || 1)]?.id;
  const visible = photo?.id === currentId ? photo : undefined;

  function report(err: unknown) {
    if (err instanceof ApiError && err.status === 401) location.replace('/organizadores');
    else setError(errorText(err));
  }

  useEffect(() => {
    let cancelled = false;
    void api<{ turns: Turn[] }>('turns').then(result => {
      if (!cancelled) setTurns(result.turns);
    }, err => { if (!cancelled) report(err); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setChoices(undefined);
    setPhoto(undefined);
    setIndex(0);
    setError('');
    if (!turn) return;
    const query = '?' + new URLSearchParams({ turn });
    let timer: number | undefined;
    async function refresh() {
      try {
        const items = await api<Choice[]>('projection' + query);
        if (!cancelled) setChoices(previous => {
          const next = new Map(items.map(item => [item.id, item]));
          const retained = (previous ?? []).flatMap(item => {
            const entry = next.get(item.id);
            next.delete(item.id);
            return entry ? [entry] : [];
          });
          return [...retained, ...shuffled([...next.values()])];
        });
      } catch (err) { if (!cancelled) report(err); }
      if (!cancelled) timer = window.setTimeout(refresh, 8000);
    }
    void refresh();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [turn, reload]);

  useEffect(() => {
    if (!currentId) return;
    let cancelled = false;
    let timer: number | undefined;
    async function check() {
      try {
        const result = await api<Slide>('projection/' + currentId);
        if (!cancelled) { setPhoto(result); setError(''); }
      } catch (err) {
        if (cancelled) return;
        setPhoto(undefined);
        if (err instanceof ApiError && err.status === 404) {
          setChoices(items => items?.filter(item => item.id !== currentId));
          return;
        }
        report(err);
      }
      if (!cancelled) timer = window.setTimeout(check, 1500);
    }
    void check();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [currentId]);

  useEffect(() => {
    if (paused || configuring || !visible || playlist.length < 2) return;
    const timer = window.setTimeout(() => setIndex(current => (current + 1) % playlist.length), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [paused, configuring, visible?.id, playlist.length, seconds]);

  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setError('Este navegador no pudo abrir la pantalla completa.');
    }
  }

  async function hidePhoto(id: string) {
    try {
      await api('photo/' + id + '/moderation', 'POST', { projectionHidden: true });
      setPhoto(current => current?.id === id ? undefined : current);
      setChoices(items => items?.filter(item => item.id !== id));
    } catch (err) { report(err); }
  }

  return <main className="projection">
    <div className="projection-controls">
      <nav className="actions" aria-label="Controles de proyección">
        <a href="/organizadores">Volver al panel</a>
          <label>Turno<select value={turn} onChange={event => { setChoices(undefined); setPhoto(undefined); setTurn(event.target.value); }}>
            <option value="">Selecciona un turno</option><option value="general">QR general</option>
            {turns.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            <option value="legacy">Sin turno registrado</option>
          </select></label>
        <button type="button" disabled={!turn} onClick={() => setReload(value => value + 1)}>Mezclar fotos</button>
        {playlist.length > 1 && <button type="button" onClick={() => setPaused(current => !current)}>{paused ? 'Reanudar' : 'Pausar'}</button>}
        {mode !== 'photo' && <button type="button" onClick={() => setShowPhrases(current => !current)}>{showPhrases ? 'Ocultar frases' : 'Mostrar frases'}</button>}
        {visible && <button type="button" onClick={() => hidePhoto(visible.id)}>Ocultar de la proyección</button>}
        <button type="button" aria-expanded={configuring} onClick={() => setConfiguring(value => !value)}>Configurar</button>
        {document.fullscreenEnabled && <button type="button" onClick={toggleFullscreen}>{fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}</button>}
      </nav>
      {configuring && <section className="projection-options" aria-label="Opciones de proyección">
        <div className="filters">
          <label>Segundos por foto<select value={seconds} onChange={event => setSeconds(Number(event.target.value))}>
            {[2, 3, 5, 8, 10, 15, 20, 30].map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label>Datos en pantalla<select value={mode} onChange={event => setMode(event.target.value as NameMode)}>
            <option value="full">Nombre completo</option><option value="first">Primer nombre</option><option value="photo">Solo la foto</option>
          </select></label>
        </div>
        <button type="button" onClick={() => setConfiguring(false)}>Listo</button>
      </section>}
    </div>
    {error && <p className="projection-message" role="alert">{error}</p>}
    {visible ? <figure className="projection-slide">
      <img key={visible.id} src={'/api/projection/' + visible.id + '/image'} alt=""/>
      {mode !== 'photo' && <figcaption>
        {visible.fullName && <strong>{mode === 'first' ? visible.fullName.trim().split(/\s+/)[0] : visible.fullName}</strong>}
        <span>{[visible.department, visible.municipality, visible.parish].filter(Boolean).join(' · ')}</span>
        {showPhrases && visible.phrase && <p className="projection-phrase">{visible.phrase}</p>}
      </figcaption>}
    </figure> : !error && <p className="projection-message" role="status">
      {!turn ? 'Selecciona un turno para proyectar sus fotos.' : !choices || currentId ? 'Cargando fotos…' : 'Todavía no hay fotos para proyectar en este turno.'}
    </p>}
  </main>;
}
