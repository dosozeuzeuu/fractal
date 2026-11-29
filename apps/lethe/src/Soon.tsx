import { Brand } from './components/Logo';

/** App pages before the contracts are live on Elysium. */
export default function Soon() {
  return (
    <div className="lethe">
      <header className="l-nav solid">
        <div className="l-wrap l-nav-row"><Brand /></div>
      </header>
      <section className="l-soon l-wrap">
        <p className="l-greek" aria-hidden="true">ΛΗΘΗ</p>
        <h1>The river opens soon.</h1>
        <p className="l-lede">
          Lethe’s vault is being deployed and tested on Elysium. When it opens, this is where you’ll shield, send,
          trade and withdraw HYPE privately.
        </p>
        <div className="l-actions">
          <a className="btn" href="/">Back to the site</a>
          <a className="btn ghost" href="/#crossing">How it works</a>
        </div>
      </section>
    </div>
  );
}
