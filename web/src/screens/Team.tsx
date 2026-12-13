import { useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@macro88/ui";
import { TEAM_STATES, type TeamCard, type TeamReport, type TeamView } from "../../../src/domain/team.js";
import { api, type Profile } from "../api";
import { BotTokens } from "./BotTokens";
import { formatWhen } from "../format";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";

const SHOWN_LINES = 5;

function stateLabel(state: TeamReport["state"]): string {
  return TEAM_STATES.find((item) => item.id === state)?.label ?? state;
}

function Status({ latest }: { latest: TeamReport | undefined }) {
  if (!latest) return <span className="status">Not started</span>;
  if (latest.state === "blocked") return <Badge tone="danger">{stateLabel(latest.state)}</Badge>;
  if (latest.state === "waiting") return <Badge tone="warning">{stateLabel(latest.state)}</Badge>;
  return <span className="status">{stateLabel(latest.state)}</span>;
}

function LogLines({ log }: { log: readonly TeamReport[] }) {
  return (
    <ol className="team-log">
      {log.map((report, index) => (
        <li key={`${report.at}-${index}`}>
          <span className="status">
            {formatWhen(report.at)}, {stateLabel(report.state)}
          </span>
          <span>{report.line}</span>
        </li>
      ))}
    </ol>
  );
}

function RoleCard({ card }: { card: TeamCard }) {
  const latest = card.log[0];
  const older = card.log.slice(SHOWN_LINES);
  const titleId = `team-${card.role.id}-title`;
  return (
    <article className="team-card" data-testid={`team-card-${card.role.id}`} aria-labelledby={titleId}>
      <header>
        <h2 id={titleId}>{card.role.title}</h2>
        <Status latest={latest} />
        {card.quiet && latest ? <span className="status">Quiet since {formatWhen(latest.at)}</span> : null}
        {latest?.agent ? <span className="mono">{latest.agent}</span> : null}
      </header>
      <div>
        <p>{card.role.job}</p>
        <p className="team-tools">
          <span className="status">Tools </span>
          <span className="mono">{card.role.tools.join(", ")}</span>
        </p>
        {card.log.length > 0 ? <LogLines log={card.log.slice(0, SHOWN_LINES)} /> : null}
        {older.length > 0 ? (
          <details>
            <summary>
              {older.length} older {older.length === 1 ? "line" : "lines"}
            </summary>
            <LogLines log={older} />
          </details>
        ) : null}
      </div>
    </article>
  );
}

export function Team({ profile }: { profile: Profile }) {
  const team = useQuery({
    queryKey: ["team", profile.id],
    queryFn: () => api<TeamView>(`/api/team?profileId=${encodeURIComponent(profile.id)}`),
  });
  const surface = usePendingSurface(team.isPending && !team.data);
  const instruction = `Read ${window.location.origin}/api/team?profileId=${encodeURIComponent(profile.id)} and set up the team it describes.`;

  return (
    <section data-testid="team" aria-label="Team">
      <div className="page-head compact">
        <div className="title-row">
          <h1 id="section-title" tabIndex={-1}>
            Team
          </h1>
          <p className="page-kicker">Each card shows the newest report from that role. This page does not approve, sign, or send.</p>
        </div>
      </div>
      <div className="team-invite">
        <p className="mono" data-testid="team-instruction">
          {instruction}
        </p>
        <Button type="button" variant="ghost" onClick={() => void navigator.clipboard.writeText(instruction)}>
          Copy
        </Button>
      </div>
      <BotTokens connect={team.data?.connect} />
      {team.isPending && !team.data && !surface.loading ? <p className="sr">Loading team</p> : null}
      <LoadingBlock pending={surface.loading} label="Loading team" />
      {team.isError ? <InlineError error={team.error} fallback="The team could not be loaded. Try again." /> : null}
      {surface.ready && team.data ? (
        <>
          <div className="team-cards">
            {team.data.cards.map((card) => (
              <RoleCard key={card.role.id} card={card} />
            ))}
          </div>
          <section aria-labelledby="team-jobs-title">
            <h2 id="team-jobs-title">Your jobs</h2>
            <ul className="team-jobs">
              {team.data.humanJobs.map((job) => (
                <li key={job}>{job}</li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </section>
  );
}
