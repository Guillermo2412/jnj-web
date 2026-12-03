import { useEffect, useRef, useState, type FormEvent } from 'react';
import { departments } from './departments';
import { api, ApiError, errorText } from './http';
import { maxPhotoLimit, turns } from './turns';

type Photo = { id: string; fullName: string; department: string; municipality: string | null; parish: string; receivedAt: string; turnId: string | null; notes: string | null; phrase: string | null; projectionHidden: boolean; phraseApproved: boolean };
type Turn = { id: string; title: string; qrUrl: string; photoLimit: number; startsAt: string; endsAt: string; paused: boolean; status: string; count: number };
type TurnPanel = { generalAllowed: boolean; generalUploads: boolean; privacyActive: boolean; turns: Turn[] };
type Gallery = { items: Photo[]; count: number; page: number; timezone: string; stats: { department: string; _count: { _all: number } }[] };
type Job = { id: string; kind: 'zip' | 'csv'; status: string; expiresAt: string | null };
const statuses: Record<string, string> = { queued: 'En cola', running: 'Preparando', ready: 'Disponible', failed: 'Falló', cancelled: 'Cancelada por eliminación' };
const empty = { name: '', department: '', municipality: '', parish: '', from: '', to: '', turn: '' };
const locationLabel = (photo: Photo) => [photo.department, photo.municipality, photo.parish].filter(Boolean).join(' · ');
const turnName = (id: string | null) => id === 'general' ? 'QR general' : id ? 'Turno ' + id : 'Sin turno registrado';
const turnLabels: Record<string, string> = { pending: 'Programado', open: 'Abierto', paused: 'En pausa', closed: 'Cerrado' };
const turnTime = new Intl.DateTimeFormat('es-GT', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Guatemala' });
const guatemalaInput = (iso: string) => new Date(Date.parse(iso) - 21600000).toISOString().slice(0, 16);
const source = (id: string, variant: string) => '/api/photo/' + id + '/' + variant;

export function Organizers() {
  const [section, setSection] = useState<'turns' | 'gallery' | 'projection'>('turns');
  const [access, setAccess] = useState<'checking' | 'signed-in' | 'signed-out'>('checking');
  const [gallery, setGallery] = useState<Gallery>();
  const [criteria, setCriteria] = useState(empty);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState<Photo>();
  const [noteStatus, setNoteStatus] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [photoLimit, setPhotoLimit] = useState<number>();
  const [turnPanel, setTurnPanel] = useState<TurnPanel>();
  const [visibleQr, setVisibleQr] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const sequence = useRef(0);
  function report(err: unknown) {
    if (err instanceof ApiError && err.status === 401) {
      setGallery(undefined);
      setSelected(undefined);
      setConfirm(false);
      setJobs([]);
      setPhotoLimit(undefined);
      setTurnPanel(undefined);
      setCriteria(empty);
      setAccess('signed-out');
    } else setError(errorText(err));
  }
  async function load(page: number, values = criteria) {
    const current = ++sequence.current;
    try {
      const result = await api<Gallery>('gallery?' + new URLSearchParams({ ...values, page: String(page) }));
      if (current !== sequence.current) return;
      setGallery(result);
      setAccess('signed-in');
    } catch (err) { if (current === sequence.current) report(err); }
  }
  async function refreshJobs() {
    try { setJobs(await api<Job[]>('jobs')); }
    catch (err) { report(err); }
  }
  async function refreshTurns() {
    try { setTurnPanel(await api<TurnPanel>('turns')); }
    catch (err) { report(err); }
  }
  useEffect(() => { void load(1); }, []);
  useEffect(() => {
    if (access !== 'signed-in') return;
    void api<{ photoLimit: number }>('settings').then(settings => setPhotoLimit(settings.photoLimit), report);
    void refreshJobs();
    void refreshTurns();
    const timer = window.setInterval(() => { void refreshJobs(); void refreshTurns(); }, 5000);
    return () => window.clearInterval(timer);
  }, [access]);
  useEffect(() => {
    if (selected && !dialog.current?.open) dialog.current?.showModal();
    if (!selected && dialog.current?.open) dialog.current.close();
  }, [selected]);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('login', 'POST', Object.fromEntries(new FormData(event.currentTarget)));
      await load(1, empty);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true);
    setError('');
    try {
      await api('logout', 'POST');
      sequence.current++;
      setAccess('signed-out');
      setGallery(undefined);
      setJobs([]);
      setPhotoLimit(undefined);
      setTurnPanel(undefined);
      setSelected(undefined);
      setCriteria(empty);
      setMessage('');
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  async function saveNote(event: FormEvent<HTMLFormElement>, photo: Photo) {
    event.preventDefault();
    const notes = String(new FormData(event.currentTarget).get('notes') ?? '');
    setBusy(true);
    setError('');
    setNoteStatus('');
    try {
      const saved = await api<{ notes: string | null }>('photo/' + photo.id + '/notes', 'POST', { notes });
      const update = (item: Photo) => item.id === photo.id ? { ...item, notes: saved.notes } : item;
      setSelected(current => current ? update(current) : current);
      setGallery(current => current ? { ...current, items: current.items.map(update) } : current);
      setNoteStatus('Nota guardada.');
    } catch (err) {
      setNoteStatus(errorText(err));
      report(err);
    } finally { setBusy(false); }
  }
  async function changeTurn(id: string, values: { paused: boolean } | { extendMinutes: number } | { enabled: boolean } |
      { startsAt: FormDataEntryValue | null; endsAt: FormDataEntryValue | null; photoLimit: number }) {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await api('turns/' + id + ('startsAt' in values ? '/schedule' : ''), 'POST', values);
      await refreshTurns();
      setMessage('Horario de recepción actualizado.');
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }

  async function reviewPhoto(photo: Photo, fields: { projectionHidden: boolean } | { phraseApproved: boolean }) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api('photo/' + photo.id + '/moderation', 'POST', fields);
      const update = (item: Photo) => item.id === photo.id ? { ...item, ...fields } : item;
      setSelected(current => current ? update(current) : current);
      setGallery(current => current ? { ...current, items: current.items.map(update) } : current);
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  async function createTurn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api<{ id: string }>('turns', 'POST', {
        title: values.get('title'), startsAt: values.get('startsAt'), endsAt: values.get('endsAt'),
        photoLimit: Number(values.get('photoLimit')),
      });
      form.reset();
      setVisibleQr(result.id);
      await refreshTurns();
      setMessage('Código QR creado.');
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  async function saveLimit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const settings = await api<{ photoLimit: number }>('settings', 'POST', { photoLimit });
      setPhotoLimit(settings.photoLimit);
      setMessage('Límite por navegador actualizado.');
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = { name: String(data.get('name')), department: String(data.get('department')),
      municipality: String(data.get('municipality')), parish: String(data.get('parish')),
      from: String(data.get('from')), to: String(data.get('to')), turn: String(data.get('turn')) };
    setCriteria(next);
    setError('');
    void load(1, next);
  }
  async function enqueue(kind: 'csv' | 'zip') {
    setError('');
    setMessage('');
    setBusy(true);
    try {
      await api('jobs', 'POST', { kind, filters: criteria });
      setMessage('La descarga se está preparando.');
      await refreshJobs();
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await api('photo/' + selected.id, 'DELETE');
      setConfirm(false);
      setSelected(undefined);
      setMessage('Fotografía eliminada de la galería.');
      await load(gallery && gallery.items.length === 1 ? Math.max(1, gallery.page - 1) : gallery?.page || 1);
      await refreshJobs();
    } catch (err) { report(err); }
    finally { setBusy(false); }
  }
  if (access === 'checking') return <section className="card login"><h1>Organizadores</h1>{error ? <><p className="error" role="alert">{error}</p><button onClick={() => { setError(''); void load(1); }}>Reintentar</button></> : <p role="status">Comprobando sesión…</p>}</section>;
  if (access === 'signed-out') return <section className="card login"><h1>Organizadores</h1><p>Ingresa para consultar la galería privada de la JnJ.</p>
    <form onSubmit={login}><label>Usuario<input name="username" autoComplete="username" required maxLength={64}/></label>
      <label>Contraseña<input name="password" type="password" autoComplete="current-password" required maxLength={256}/></label>
      {error && <p className="error" role="alert">{error}</p>}<button disabled={busy}>Iniciar sesión</button></form></section>;

  const total = gallery?.stats.reduce((sum, entry) => sum + entry._count._all, 0) || 0;
  const photoTurnName = (id: string | null) => turnPanel?.turns.find(turn => turn.id === id)?.title ?? turnName(id);
  const date = (value: string) => new Intl.DateTimeFormat('es-GT', { dateStyle: 'medium', timeStyle: 'short', timeZone: gallery?.timezone || 'America/Guatemala' }).format(new Date(value));
  const page = gallery?.page || 1;
  const pages = Math.max(1, Math.ceil((gallery?.count || 0) / 24));
  return <div className="admin">
    <div className="admin-heading"><h1>Organizadores</h1><button className="secondary" disabled={busy} onClick={logout}>Cerrar sesión</button></div>
    <div className="admin-workspace">
      <nav className="admin-menu card" aria-label="Secciones del panel">
        <button type="button" aria-pressed={section === 'turns'} onClick={() => setSection('turns')}>Turnos y QR</button>
        <button type="button" aria-pressed={section === 'gallery'} onClick={() => setSection('gallery')}>Galería</button>
        <button type="button" aria-pressed={section === 'projection'} onClick={() => setSection('projection')}>Proyección</button>
      </nav>
      <div className="admin-content">
      {error && <p className="error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <section className="card" aria-labelledby="projection-title" hidden={section !== 'projection'}>
      <h2 id="projection-title">Carrusel para pantallas grandes</h2>
      <a href="/proyeccion" target="_blank" rel="noopener">Abrir carrusel en otra pestaña</a>
    </section>
    <section className="card admin-card" hidden={section !== 'turns'}>
      <h2>Turnos y QR</h2>
      <details className="privacy" open>
        <summary>Control de turnos y códigos QR</summary>
        {!turnPanel ? <p>Consultando los horarios…</p> : <>
          <h3>Crear código QR</h3>
          <form className="filters" onSubmit={createTurn}>
            <label>Nombre<input name="title" required maxLength={80}/></label>
            <label>Inicio en Guatemala<input name="startsAt" type="datetime-local" required/></label>
            <label>Cierre en Guatemala<input name="endsAt" type="datetime-local" required/></label>
            <label>Fotos por navegador<input name="photoLimit" type="number" min={1} max={maxPhotoLimit} defaultValue={10} required/></label>
            <button disabled={busy}>Generar QR</button>
          </form>
          {!turnPanel.privacyActive && <p>Recepción pendiente de habilitación por privacidad.</p>}
          <p>QR general: <strong>{turnPanel.generalAllowed && turnPanel.generalUploads ? 'habilitado' : 'deshabilitado'}</strong></p>
          {turnPanel.generalAllowed ? <button type="button" className="secondary" disabled={busy} onClick={() => changeTurn('general', { enabled: !turnPanel.generalUploads })}>
            {turnPanel.generalUploads ? 'Desactivar QR general' : 'Activar QR general'}
          </button> : <p>El QR general está desactivado en la configuración del servidor.</p>}
          <ul className="turn-list">{turnPanel.turns.map(turn => <li key={turn.id}>
            <strong>{turn.title}</strong> · {turnLabels[turn.status]} · {turn.count} recibidas · {turn.photoLimit} fotos de cupo
            <p>{turnTime.format(new Date(turn.startsAt))} a {turnTime.format(new Date(turn.endsAt))} (Guatemala)</p>
            <button type="button" className="secondary" disabled={busy} onClick={() => changeTurn(turn.id, { paused: !turn.paused })}>
              {turn.paused ? 'Reanudar turno' : 'Pausar turno'}
            </button>
            <button type="button" className="secondary" onClick={() => setVisibleQr(current => current === turn.id ? '' : turn.id)}>
              {visibleQr === turn.id ? 'Ocultar QR' : 'Ver QR'}
            </button>
            {visibleQr === turn.id && <div className="turn-qr">
              <img src={'/api/turns/' + turn.id + '/qr'} alt={'Código QR para ' + turn.title} width={200} height={200}/>
              <div className="actions"><a href={'/api/turns/' + turn.id + '/qr?download=1'}>Descargar PNG</a>
                <a href={turn.qrUrl} target="_blank" rel="noopener">Abrir formulario</a></div>
            </div>}
            <details className="turn-qr">
              <summary>Editar horario y cupo</summary>
              <form className="filters" onSubmit={event => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void changeTurn(turn.id, { startsAt: data.get('startsAt'), endsAt: data.get('endsAt'), photoLimit: Number(data.get('photoLimit')) });
              }} key={turn.startsAt + turn.endsAt + turn.photoLimit}>
                <label>Inicio en Guatemala<input name="startsAt" type="datetime-local" defaultValue={guatemalaInput(turn.startsAt)} required/></label>
                <label>Cierre en Guatemala<input name="endsAt" type="datetime-local" defaultValue={guatemalaInput(turn.endsAt)} required/></label>
                <label>Fotos por navegador<input name="photoLimit" type="number" min={1} max={maxPhotoLimit} defaultValue={turn.photoLimit} required/></label>
                <button disabled={busy}>Guardar horario y cupo</button>
              </form>
            </details>
            <form className="limit-form" onSubmit={event => {
              event.preventDefault();
              void changeTurn(turn.id, { extendMinutes: Number(new FormData(event.currentTarget).get('minutes')) });
            }}>
              <label>Minutos adicionales<input name="minutes" type="number" defaultValue={15} min={1} max={180} required/></label>
              <button disabled={busy}>Extender turno</button>
            </form>
          </li>)}</ul>
        </>}
      </details>
      <details className="privacy">
        <summary>Límite de fotografías por navegador</summary>
        <form className="limit-form" onSubmit={saveLimit}>
          <label>Máximo de fotografías<select value={photoLimit ?? ''} disabled={busy || photoLimit === undefined} onChange={event => setPhotoLimit(Number(event.target.value))}>
            <option value="" disabled>Cargando…</option>
            {Array.from({ length: maxPhotoLimit }, (_, index) => <option key={index + 1}>{index + 1}</option>)}
          </select></label>
          <button disabled={busy || photoLimit === undefined}>Guardar límite</button>
        </form>
      </details>
    </section>
    <div hidden={section !== 'gallery'}>
    <section className="card admin-card"><div className="admin-heading"><h2>Fotografías recibidas <span className="count">{total}</span></h2></div>
      <details className="privacy"><summary>Ver cantidades por departamento</summary>
        <ul className="stats">{departments.map(d => <li key={d}>{d} <strong>{gallery?.stats.find(entry => entry.department === d)?._count._all || 0}</strong></li>)}</ul>
      </details>
      <form className="filters" onSubmit={search}>
        <label>Turno<select name="turn"><option value="">Todos</option><option value="general">QR general</option>
          {(turnPanel?.turns ?? turns.map(turn => ({ id: turn.id, title: 'Turno ' + turn.id }))).map(turn =>
            <option value={turn.id} key={turn.id}>{turn.title}</option>)}
          <option value="legacy">Sin turno registrado</option></select></label>
        <label>Nombre<input name="name" maxLength={150}/></label>
        <label>Departamento<select name="department"><option value="">Todos</option>{departments.map(d => <option key={d}>{d}</option>)}</select></label>
        <label>Municipio<input name="municipality" maxLength={150}/></label>
        <label>Parroquia<input name="parish" maxLength={150}/></label>
        <label>Desde<input type="date" name="from"/></label><label>Hasta<input type="date" name="to"/></label>
        <button>Filtrar</button>
      </form>
      <div className="actions exports"><button className="secondary" disabled={busy} onClick={() => enqueue('csv')}>Exportar CSV</button>
        <button className="secondary" disabled={busy} onClick={() => enqueue('zip')}>Preparar descarga por lotes</button></div>
      {!!jobs.length && <details className="privacy" open><summary>Descargas preparadas</summary><ul className="jobs">{jobs.map(job =>
        <li key={job.id}><strong>{job.kind.toUpperCase()}</strong> · {statuses[job.status] || job.status} {job.status === 'ready' && job.expiresAt && <a href={'/api/jobs/' + job.id + '/download'}>Descargar hasta {date(job.expiresAt)}</a>}</li>)}</ul></details>}
    </section>
    <section aria-label="Resultados">
      <p>{gallery?.count || 0} resultados</p>
      {!gallery?.items.length && <p>Por ahora no hay fotografías con estos filtros.</p>}
      <div className="gallery">{gallery?.items.map(photo => <button key={photo.id} className="tile" onClick={() => { setSelected(photo); setConfirm(false); setError(''); setNoteStatus(''); }}>
        <img loading="lazy" src={source(photo.id, 'thumb')} alt=""/><span><strong>{photo.fullName}</strong><small>{locationLabel(photo)}</small><small>{photoTurnName(photo.turnId)}</small>
          {photo.projectionHidden && <small>Oculta en proyección</small>}</span>
      </button>)}</div>
      {pages > 1 && <nav className="actions pagination" aria-label="Paginación"><button className="secondary" disabled={page <= 1} onClick={() => load(page - 1)}>Anterior</button><span>Página {page} de {pages}</span><button className="secondary" disabled={page >= pages} onClick={() => load(page + 1)}>Siguiente</button></nav>}
    </section>
    </div>
    </div>
    </div>
    <dialog ref={dialog} onClose={() => { setSelected(undefined); setConfirm(false); }} aria-label="Detalle de fotografía">
      {selected && <><div className="admin-heading"><h2>{selected.fullName}</h2><button className="secondary" onClick={() => setSelected(undefined)}>Cerrar</button></div>
      <img className="enlarged" src={source(selected.id, 'full')} alt={'Fotografía de ' + selected.fullName}/>
      <p>{locationLabel(selected)}<br/>{photoTurnName(selected.turnId)} · {date(selected.receivedAt)}</p>
      <section className="privacy" aria-label="Controles de proyección">
        <button type="button" disabled={busy} onClick={() => reviewPhoto(selected, { projectionHidden: !selected.projectionHidden })}>
          {selected.projectionHidden ? 'Volver a incluir en la proyección' : 'Ocultar de la proyección'}
        </button>
        {selected.phrase && <>
          <p>Frase: <strong>{selected.phraseApproved ? 'Aprobada' : 'Pendiente'}</strong></p>
          <blockquote>{selected.phrase}</blockquote>
          <button type="button" className="secondary" disabled={busy} onClick={() => reviewPhoto(selected, { phraseApproved: !selected.phraseApproved })}>
            {selected.phraseApproved ? 'Ocultar frase' : 'Aprobar frase'}
          </button>
        </>}
      </section>
      <form className="photo-notes" key={selected.id} onSubmit={event => saveNote(event, selected)}>
        <label>Notas de organización<textarea name="notes" defaultValue={selected.notes ?? ''} onChange={() => setNoteStatus('')} maxLength={2000} rows={3}/></label>
        <button type="submit" disabled={busy}>Guardar notas</button>
        {noteStatus && <p role="status">{noteStatus}</p>}
      </form>
      <div className="actions"><a href={source(selected.id, 'download')}>Descargar fotografía</a>
        <button className="danger" disabled={busy} onClick={() => setConfirm(true)}>Eliminar</button></div>
      {confirm && <div className="delete-confirm"><p>¿Eliminar esta fotografía y sus datos de la galería?</p><div className="actions">
        <button className="danger" disabled={busy} onClick={remove}>Confirmar eliminación</button><button className="secondary" onClick={() => setConfirm(false)}>Cancelar</button>
      </div></div>}{error && <p className="error" role="alert">{error}</p>}</>}
    </dialog>
  </div>;
}
