import { asc, desc, ne } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations, users } from "@/db/schema";
import { saveStaffAction } from "@/lib/admin-actions";
import { ActionForm } from "@/components/action-form";
import { StaffEditModal } from "@/components/admin/staff-edit-modal";
import { formatDateTime } from "@/lib/utils";
import { guardPage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function StaffPage() {
  const actor = await guardPage("admin");
  const [team, conversations] = await Promise.all([
    db.select().from(users).where(ne(users.role, "customer")).orderBy(asc(users.id)),
    db.select().from(aiConversations).orderBy(desc(aiConversations.updatedAt)).limit(8),
  ]);

  return (
    <div className="space-y-10">
      <section>
        <header className="border-b border-line/80 pb-5">
          <p className="eyebrow">Administration</p>
          <h1 className="display mt-1 text-3xl text-ink">Staff &amp; roles</h1>
          <p className="mt-2 text-sm text-ink-soft">
            Permissions are enforced on the server, not merely hidden in the interface.
          </p>
        </header>

        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[660px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase text-muted">
                <th>Member</th>
                <th>Username</th>
                <th>Phone</th>
                <th>Role</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {team.map((member) => (
                <tr key={member.id} className="border-b border-line/60 last:border-0">
                  <td>
                    <p className="font-medium text-ink">
                      {member.fullName || member.email}
                      {member.id === actor.id ? (
                        <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-[0.62rem] font-normal uppercase tracking-wider text-muted">
                          You
                        </span>
                      ) : null}
                    </p>
                    <p className="text-xs text-muted">{member.email}</p>
                  </td>
                  <td className="font-mono text-xs text-ink-soft">{member.username || "—"}</td>
                  <td className="text-xs text-ink-soft">{member.phone || "—"}</td>
                  <td>
                    <span className="chip capitalize">{member.role}</span>
                  </td>
                  <td className="text-right">
                    <StaffEditModal
                      member={{
                        id: member.id,
                        fullName: member.fullName,
                        email: member.email,
                        username: member.username,
                        phone: member.phone,
                        role: member.role,
                      }}
                      isSelf={member.id === actor.id}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-8">
          <h2 className="display text-2xl text-ink">Add or update team member</h2>
          <ActionForm
            action={saveStaffAction}
            submitLabel="Save team member"
            className="card mt-4 grid gap-4 p-6 sm:grid-cols-2"
          >
            <div>
              <label className="label" htmlFor="fullName">Name</label>
              <input id="fullName" name="fullName" className="field" />
            </div>
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input id="email" name="email" type="email" required className="field" />
            </div>
            <div>
              <label className="label" htmlFor="role">Role</label>
              <select id="role" name="role" className="field">
                <option value="uploader">Content uploader — catalogue &amp; content only</option>
                <option value="staff">Staff — orders, stock, appointments</option>
                <option value="admin">Admin — everything</option>
                <option value="customer">Customer — no back office</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="password">Password (optional for existing)</label>
              <input id="password" name="password" type="password" minLength={6} className="field" />
            </div>
          </ActionForm>
        </div>
      </section>

      <section>
        <h2 className="display text-2xl text-ink">Concierge conversations</h2>
        <p className="mt-2 text-sm text-ink-soft">
          Review what visitors ask, and turn recurring questions into FAQ entries.
        </p>
        <ul className="mt-4 space-y-3">
          {conversations.map((conversation) => {
            const transcript = (conversation.transcript ?? []) as Array<{ role: string; content: string }>;
            const lastUser = [...transcript].reverse().find((m) => m.role === "user");
            return (
              <li key={conversation.id} className="card p-4 text-sm">
                <p className="text-xs text-muted">
                  {formatDateTime(conversation.updatedAt)} · {transcript.length} messages
                  {conversation.escalatedToWhatsapp ? " · handed to WhatsApp" : ""}
                </p>
                <p className="mt-1 text-ink-soft">“{lastUser?.content ?? "—"}”</p>
              </li>
            );
          })}
          {conversations.length === 0 ? (
            <li className="card p-6 text-sm text-muted">No conversations logged yet.</li>
          ) : null}
        </ul>
      </section>
    </div>
  );
}
