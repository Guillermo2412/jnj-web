import { useEffect, useRef, useState, type FormEvent } from 'react';
import { departments } from './departments';
import { municipalitiesFor } from './municipalities';
import { api, ApiError, errorText, upload } from './http';
import { brand } from './brand';
import { turnRoute } from './turns';

type Settings = { used: number; photoLimit: number; maxBytes: number; formats: string[]; turn: {
  id: string; title: string; custom: boolean; startsAt: string; endsAt: string; status: 'pending' | 'open' | 'closed' | 'paused';
} | null; privacy: {
  active: boolean;
} };
const received = '¡Recibimos tu fotografía! Gracias por ser parte de la JnJ.';
type Facing = 'user' | 'environment';
const draftKey = 'jnj-participant-draft';
const turnId = turnRoute.exec(location.pathname)?.[1];
const turnQuery = turnId ? '?turn=' + turnId : '';
const eventTime = new Intl.DateTimeFormat('es-GT', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Guatemala' });
const emptyDraft = { fullName: '', department: '', municipality: '', parish: '' };

function readDraft(): typeof emptyDraft {
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
    if (!saved) return emptyDraft;
    const department = departments.find(name => name === saved.department) || '';
    const municipality = municipalitiesFor(department).find(name =>
      typeof saved.municipality === 'string' &&
      name.localeCompare(saved.municipality.trim(), 'es-GT', { sensitivity: 'base' }) === 0) || '';
    return {
      fullName: typeof saved.fullName === 'string' ? saved.fullName.slice(0, 150) : '',
      department,
      municipality,
      parish: typeof saved.parish === 'string' ? saved.parish.slice(0, 150) : '',
    };
  } catch {
    return emptyDraft;
  }
}

function canvasPhoto(source: CanvasImageSource, width: number, height: number, format: string) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob && blob.type === format ? resolve(blob) : reject(new Error()), format, 0.82));
}

export function Participant() {
  const [draft, setDraft] = useState(readDraft);
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [photo, setPhoto] = useState<Blob>();
  const [preview, setPreview] = useState('');
  const [editingData, setEditingData] = useState(() => !(draft.fullName.trim() && draft.department && draft.municipality && draft.parish.trim()));
  const formHeading = useRef<HTMLHeadingElement>(null);
  const [phrase, setPhrase] = useState('');
  useEffect(() => { formHeading.current?.focus(); }, [editingData]);
  const [camera, setCamera] = useState<Facing | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<number>();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const busy = useRef(false);
  const requestKey = useRef('');
  function updateDraft(field: keyof typeof emptyDraft, value: string) {
    const next = { ...draft, [field]: value };
    if (field === 'department' && value !== draft.department) next.municipality = '';
    setDraft(next);
    try { sessionStorage.setItem(draftKey, JSON.stringify(next)); }
    catch { /* El formulario sigue disponible si el navegador bloquea el almacenamiento. */ }
  }
  const load = async () => {
    setError('');
    try {
      const get = () => api<Settings>('participant' + turnQuery);
      const value = navigator.locks ? await navigator.locks.request('jnj-browser-cookie', get) : await get();
      setSettings(value);
    } catch (err) { setError(errorText(err)); }
  };
  useEffect(() => {
    void load();
    return () => stream.current?.getTracks().forEach(track => track.stop());
  }, []);
  useEffect(() => {
    if (!photo) { setPreview(''); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  useEffect(() => {
    if (camera && video.current) video.current.srcObject = stream.current;
  }, [camera]);

  const format = settings?.formats.includes('jpeg') ? 'image/jpeg' : settings?.formats.includes('webp') ? 'image/webp' : 'image/png';
  function stop() {
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    setCamera(null);
  }
  async function begin(facing: Facing) {
    setError('');
    setPreparing(true);
    stop();
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error();
      const width = { ideal: 1280 };
      try {
        stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: facing }, width }, audio: false });
      } catch (err) {
        if (!(err instanceof DOMException) || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw err;
        stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width }, audio: false });
      }
      const actual = stream.current.getVideoTracks()[0]?.getSettings().facingMode;
      if (actual && actual !== facing) {
        stop();
        setError(facing === 'environment' ? 'Este dispositivo no ofreció una cámara trasera.' : 'Este dispositivo no ofreció una cámara frontal.');
        return;
      }
      setCamera(facing);
    } catch { setError('No pudimos abrir la cámara. Revisa el permiso, usa una conexión HTTPS o selecciona una foto.'); }
    finally { setPreparing(false); }
  }
  function ready(image: Blob) {
    if (image.size > (settings?.maxBytes || 0)) throw new Error();
    setPhoto(image);
    setResult('');
    requestKey.current = crypto.randomUUID();
  }
  async function capture() {
    if (!video.current?.videoWidth) { setError('Espera a que la cámara esté lista.'); return; }
    setPreparing(true);
    try {
      ready(await canvasPhoto(video.current, video.current.videoWidth, video.current.videoHeight, format));
      stop();
    } catch { setError('No pudimos preparar la foto. Prueba otra toma.'); }
    finally { setPreparing(false); }
  }
  async function choose(file?: File) {
    if (!file) return;
    setError('');
    if (file.size > 30 * 1024 * 1024) { setError('Elige una fotografía de menos de 30 MB.'); return; }
    setPreparing(true);
    try {
      const bitmap = await createImageBitmap(file);
      try { ready(await canvasPhoto(bitmap, bitmap.width, bitmap.height, format)); }
      finally { bitmap.close(); }
      stop();
    } catch { setError('No pudimos preparar la imagen. Elige una foto JPEG, PNG o WebP de menor tamaño.'); }
    finally { setPreparing(false); }
  }
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !settings) return;
    if (editingData) {
      if (!draft.fullName.trim() || !draft.department || !draft.municipality || !draft.parish.trim()) {
        setError('Completa tu nombre, departamento, municipio y parroquia.');
        return;
      }
      setError('');
      setEditingData(false);
      return;
    }
    if (!photo || preparing || camera !== null) return;
    const form = new FormData();
    for (const [name, value] of Object.entries(draft)) form.set(name, value);
    if (!settings.turn) form.set('phrase', phrase);
    form.set('photo', photo, 'foto');
    busy.current = true;
    setError('');
    setProgress(0);
    try {
      const result = await upload(form, requestKey.current, setProgress, turnQuery);
      setSettings({ ...settings, used: result.used, photoLimit: result.photoLimit });
      setResult(result.submitted ? received : '');
      if (result.submitted) {
        setPhoto(undefined);
        setPhrase('');
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await load();
      else setError(errorText(err));
    }
    finally { busy.current = false; setProgress(undefined); }
  }
  return <div className="participant-layout">
    <section className="welcome">
      <div className="welcome-copy"><p className="kicker">{brand.edition}</p><h1>¡Comparte tu alegría de la JNJ!</h1>
      <p>toma una foto y comparte tu recuerdo de la Jornada.</p></div>
      
    </section>
    <section className="card">
      {settings?.turn && <p><strong>{settings.turn.title}</strong><br/>
        Abre el {eventTime.format(new Date(settings.turn.startsAt))}.<br/>
        Cierra el {eventTime.format(new Date(settings.turn.endsAt))}. Hora de Guatemala.</p>}
      {!settings ? <><h2>Compartenos tu mejor foto</h2>{error ? <><p role="alert" className="error">{error}</p><button onClick={load}>Reintentar</button></> : <p role="status">Cargando formulario…</p>}</> :
      settings.used >= settings.photoLimit ? <div className="success">
        <div className="check" aria-hidden="true">✓</div>
        <h2 role="status">{result || (settings.photoLimit === 1 && settings.used === 1
          ? 'Ya compartiste tu fotografía. ¡Gracias por participar en la JnJ!'
          : 'Ya alcanzaste el límite de fotografías. ¡Gracias por participar en la JnJ!')}</h2>
        <p>{settings.turn ? 'Cupo disponible para este turno: 0 fotos.' : <>Fotografías enviadas desde este navegador: {settings.used} de {settings.photoLimit}.</>}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="secondary" onClick={load}>Actualizar cupo</button>
      </div> :
      !settings.privacy.active ? <p role="status">La recepción de fotografías aún no está habilitada.</p> :
      settings.turn && settings.turn.status !== 'open' ? <div>
        <p role="status">{settings.turn.status === 'pending' ? 'Este turno aún no ha comenzado.' :
          settings.turn.status === 'paused' ? 'La recepción está en pausa.' : 'Este turno terminó. ¡Gracias por participar en la JnJ!'}</p>
        <button type="button" className="secondary" onClick={load}>Actualizar horario</button>
      </div> :
      <form onSubmit={send}>
        <div className="photo-form-heading">
          <h2 ref={formHeading} tabIndex={-1}>{editingData ? 'Completa tus datos' : 'Envía tus fotos'}</h2>
          <p className="photo-remaining" role="status"><strong>{settings.photoLimit - settings.used}</strong> fotos disponibles</p>
        </div>
        {result && <p className="photo-receipt" role="status">{result}</p>}
        <fieldset disabled={progress !== undefined}>
          {editingData ? <>
          <label>Nombre completo<input name="fullName" autoComplete="name" maxLength={150} required placeholder="Escribe tu nombre y apellido" value={draft.fullName} onChange={event => updateDraft('fullName', event.target.value)}/></label>
          <div className="two"><label>Departamento<select name="department" required value={draft.department} onChange={event => updateDraft('department', event.target.value)}><option value="" disabled>Selecciona</option>{departments.map(d => <option key={d}>{d}</option>)}</select></label>
          <label>Municipio<select name="municipality" required disabled={!draft.department} value={draft.municipality} onChange={event => updateDraft('municipality', event.target.value)}>
            <option value="" disabled>{draft.department ? 'Selecciona un municipio' : 'Selecciona primero el departamento'}</option>
            {municipalitiesFor(draft.department).map(name => <option key={name}>{name}</option>)}
          </select></label></div>
          <label>Parroquia<input name="parish" required maxLength={150} placeholder="Nombre de tu parroquia" value={draft.parish} onChange={event => updateDraft('parish', event.target.value)}/></label>
          <button className="send" type="submit">Guardar datos y continuar</button>
          </> : <>
          <div className="photo-participant">
            <div><strong>{draft.fullName}</strong><small>{draft.department} · {draft.municipality} · {draft.parish}</small></div>
            <button className="secondary" type="button" disabled={preparing} onClick={() => { stop(); setError(''); setEditingData(true); }}>Editar datos</button>
          </div>
          <div className="photo-box">
            {camera ? <><video className={camera === 'user' ? 'selfie' : undefined} ref={video} autoPlay muted playsInline/>
              <div className="actions"><button type="button" disabled={preparing} onClick={capture}>Capturar</button>
                <button type="button" className="secondary" disabled={preparing} onClick={() => begin(camera === 'user' ? 'environment' : 'user')}>{camera === 'user' ? 'Usar cámara trasera' : 'Usar cámara frontal'}</button>
                <button type="button" className="secondary" onClick={stop}>Cerrar cámara</button></div></> :
            photo ? <><img className="preview" src={preview} alt="Vista previa de tu fotografía"/><div className="actions">
              <button type="button" className="secondary" onClick={() => { setPhoto(undefined); setError(''); }}>Cambiar foto</button>
            </div></> : <><strong>{result ? 'Tomar otra foto' : 'Tu fotografía'}</strong><div className="actions"><button type="button" onClick={() => begin('user')} disabled={preparing}>Cámara frontal (selfie)</button>
              <button type="button" className="secondary" onClick={() => begin('environment')} disabled={preparing}>Cámara trasera</button>
              <label className="file-picker secondary">Seleccionar foto<input type="file" accept="image/*" aria-label="Seleccionar foto" disabled={preparing} onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }}/></label>
            </div></>}
            {preparing && <p role="status">Preparando fotografía…</p>}
          </div>
          {photo && <>
            {!settings.turn && <label>Frase motivacional (opcional)
              <input name="phrase" maxLength={160} value={phrase} onChange={event => setPhrase(event.target.value)} placeholder="Escribe una frase para acompañar tu foto" aria-describedby="phrase-help"/>
              <small id="phrase-help">Si escribes una frase, podrá mostrarse junto a tu foto en las pantallas del evento.</small>
            </label>}
            <button className="send" type="submit" disabled={preparing || camera !== null}>Enviar fotografía</button>
          </>}
          </>}
          {error && <p className="error" role="alert">{error}</p>}
        </fieldset>
        {progress !== undefined && <div className="loading" role="status"><progress max={100} value={progress} aria-label="Progreso de carga"/><span>{progress === 100 ? 'Guardando fotografía…' : 'Enviando · ' + progress + '%'}</span></div>}
      </form>}
    </section>
  </div>;
}
