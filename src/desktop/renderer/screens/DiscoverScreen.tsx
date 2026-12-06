/**
 * Discover screen (spec 0022, T-0022-10; capability spec 0001) — turn an idea for a pack into a
 * concrete brief through a short conversation, then carry it into the guided lifecycle.
 *
 * The conversation is the CLI's own `discover` loop, run unchanged on the main process: each
 * question arrives here, each answer goes back, and the brief is shown for confirmation before it
 * counts. Nothing is written to the computer (Constitution P4) — the only effect of a confirmed
 * brief is that its Minecraft version, loader, theme and playstyle are carried into Resolve, where
 * mods that fit it can be suggested.
 */
import { useState } from 'react';
import type { CapabilityResult, DiscoverRunDetail, ModpackBrief } from '../../shared/ipc-contract.ts';
import { ConversationView, useConversation } from '../components/Conversation.tsx';
import { Outcome } from '../components/Outcome.tsx';
import { useWorkflow } from '../workflow.ts';

export interface DiscoverScreenProps {
  readonly expert: boolean;
}

const LOADERS = ['neoforge', 'forge', 'fabric', 'quilt'];

export function DiscoverScreen({ expert }: DiscoverScreenProps): JSX.Element {
  const workflow = useWorkflow();
  const conversation = useConversation('discover');
  const [result, setResult] = useState<CapabilityResult<DiscoverRunDetail> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [carried, setCarried] = useState(false);

  const begin = async (): Promise<void> => {
    setResult(null);
    setError(null);
    setCarried(false);
    try {
      const outcome = await conversation.start((sessionId) =>
        window.mpa.discover({ sessionId, audienceLevel: expert ? 'expert' : 'beginner' }),
      );
      if (outcome !== undefined) setResult(outcome);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const brief = result?.data?.brief;

  const carry = (b: ModpackBrief): void => {
    workflow.set({
      minecraft: b.minecraftVersion.raw,
      ...(LOADERS.includes(b.loader.family) ? { loader: b.loader.family } : {}),
      briefTheme: b.theme,
      briefPlaystyle: b.playstyle ?? '',
    });
    setCarried(true);
  };

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Discover your pack</h1>
        <p className="muted">
          Describe the pack you have in mind and answer a few questions. You end up with a short
          brief — version, loader, style — that the next steps build on. Nothing is written to your
          computer here.
        </p>
      </header>

      {!conversation.running && (
        <div className="actions">
          <button className="btn" onClick={() => void begin()}>
            {result === null ? 'Start' : 'Start over'}
          </button>
        </div>
      )}

      {(conversation.running || conversation.turns.length > 0) && (
        <ConversationView
          conversation={conversation}
          placeholder="For example: a cozy farming pack to play with two friends"
          quickYes="Yes, this brief is right"
        />
      )}

      {error !== null && (
        <Outcome tone="err" headline="The conversation could not run." detail={<code>{error}</code>} />
      )}

      {brief !== undefined && (
        <section className="report">
          <h2>Your brief</h2>
          <ul className="list">
            <li>
              <strong>Theme:</strong> {brief.theme}
            </li>
            {brief.playstyle !== undefined && (
              <li>
                <strong>Playstyle:</strong> {brief.playstyle}
              </li>
            )}
            <li>
              <strong>Minecraft:</strong> {brief.minecraftVersion.raw} on {brief.loader.family}
              {expert && ` (${brief.loader.version})`}
            </li>
            <li>
              <strong>Played:</strong>{' '}
              {brief.distribution === 'server'
                ? `on a server${brief.serverPlayers !== undefined ? ` for ${brief.serverPlayers} players` : ''}`
                : 'single player'}
            </li>
            {brief.mustHaveMechanics.length > 0 && (
              <li>
                <strong>Must have:</strong> {brief.mustHaveMechanics.join(', ')}
              </li>
            )}
            {brief.defaultsApplied.length > 0 && (
              <li className="muted">Filled in for you: {brief.defaultsApplied.join(', ')}</li>
            )}
          </ul>
        </section>
      )}

      {result !== null && brief !== undefined && (
        <Outcome
          tone="ok"
          headline={carried ? 'Brief carried into Resolve.' : 'Brief confirmed.'}
          detail={
            carried ? (
              'Resolve now uses this version and loader, and can suggest mods that fit the brief.'
            ) : (
              <>
                <p>Nothing was written. Use the brief to set up the next step.</p>
                <div className="actions">
                  <button className="btn ghost" onClick={() => carry(brief)}>
                    Use this brief
                  </button>
                </div>
              </>
            )
          }
          {...(carried ? { nextCapabilityId: 'resolve' } : {})}
        />
      )}

      {result !== null && brief === undefined && (
        <Outcome
          tone="warn"
          headline={result.data?.cancelled === true ? 'Conversation closed.' : 'No brief this time.'}
          detail="Nothing was written. Start again whenever you like."
        />
      )}

      {expert && result !== null && <pre className="plan">{result.output}</pre>}
    </div>
  );
}
