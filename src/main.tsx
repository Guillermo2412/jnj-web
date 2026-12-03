import { createRoot } from 'react-dom/client';
import { Participant } from './participant';
import { Organizers } from './organizers';
import { Projection } from './projection';
import { brand } from './brand';
import { turnRoute } from './turns';
import './style.css';

const privatePage = location.pathname === '/organizadores';
const participantPage = turnRoute.test(location.pathname) ? location.pathname : '/';
function App() {
  if (location.pathname === '/proyeccion') return <Projection/>;
  return <div className="shell">
    <header className="masthead"><a href={participantPage} className="identity">
      <img className="logo" src={brand.logoUrl} width={360} height={321} alt=""/>
      <span>{brand.name}<small>{brand.region}</small></span>
    </a>{privatePage && <a className="quiet-link" href="/">Participantes</a>}</header>
    <main>{privatePage ? <Organizers/> : <Participant/>}</main>
    <footer>{brand.name} · {brand.region}</footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
