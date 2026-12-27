"use client";

import { useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { AdminOnly, AdminOnlyNote, ErrorAlert, LoadingRows, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

/** What customers can book, where it is, and how bookings are handled. */

const NEW_SERVICE = {
  name: "",
  kind: "stay",
  price: "",
  capacity: 1,
  maxGuests: 2,
  perPerson: false,
  times: "",
  durationMinutes: 60,
  description: "",
  photo: "",
};

function toDraft(settings) {
  return {
    ...settings,
    location: { name: "", address: "", latitude: "", longitude: "", ...(settings.location ?? {}) },
    services: settings.services.map((service) => ({ ...service, times: service.times.join(", ") })),
  };
}

function toPayload(draft) {
  return {
    ...draft,
    services: draft.services.map((service) => ({
      ...service,
      times: service.times.split(",").map((time) => time.trim()).filter(Boolean),
    })),
  };
}

function Field({ id, label, hint, className, ...props }) {
  return (
    <div className={className ? `space-y-1.5 ${className}` : "space-y-1.5"}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} value={props.value ?? ""} />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Toggle({ id, label, hint, checked, onChange }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border p-3">
      <div>
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function Service({ index, service, onChange, onRemove }) {
  const id = (name) => `service-${index}-${name}`;
  const set = (name) => (event) => onChange({ ...service, [name]: event.target.value });
  const stay = service.kind === "stay";
  return (
    <fieldset className="space-y-4 py-5 first:pt-0 last:pb-0">
      <legend className="sr-only">{service.name || "New service"}</legend>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={id("name")} label="Name" className="lg:col-span-2" maxLength={60} required value={service.name} onChange={set("name")} />
        <div className="space-y-1.5">
          <Label htmlFor={id("kind")}>Booked by</Label>
          <Select value={service.kind} onValueChange={(kind) => onChange({ ...service, kind })}>
            <SelectTrigger id={id("kind")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="stay">Night</SelectItem>
              <SelectItem value="slot">Set time</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Field
          id={id("price")}
          label={stay ? "Price per night" : service.perPerson ? "Price per person" : "Price"}
          type="number"
          min="0"
          required
          value={service.price}
          onChange={set("price")}
        />
        <Field
          id={id("capacity")}
          label={stay ? "How many you have" : service.perPerson ? "People per time" : "Bookings per time"}
          type="number"
          min="1"
          required
          value={service.capacity}
          onChange={set("capacity")}
        />
        {stay || !service.perPerson ? (
          <Field id={id("guests")} label="Guests in each" type="number" min="1" required value={service.maxGuests} onChange={set("maxGuests")} />
        ) : null}
        {!stay ? (
          <>
            <Field id={id("times")} label="Start times" placeholder="07:00, 17:00" required value={service.times} onChange={set("times")} />
            <Field id={id("length")} label="Length in minutes" type="number" min="5" required value={service.durationMinutes} onChange={set("durationMinutes")} />
          </>
        ) : null}
      </div>
      {!stay ? (
        <Toggle
          id={id("person")}
          label="Charge per person"
          hint="Off means one price for the whole booking."
          checked={service.perPerson}
          onChange={(perPerson) => onChange({ ...service, perPerson })}
        />
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={id("about")}>Short description</Label>
        <Textarea id={id("about")} maxLength={300} value={service.description ?? ""} onChange={set("description")} />
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <Field
          id={id("photo")}
          label="Photo link (optional)"
          type="url"
          placeholder="https://"
          className="min-w-0 flex-1 basis-60"
          value={service.photo}
          onChange={set("photo")}
        />
        <Button type="button" variant="ghost" onClick={onRemove}>
          <Trash2 />
          Remove
        </Button>
      </div>
    </fieldset>
  );
}

export default function BookingSettingsPage() {
  const { isAdmin } = useAuth();
  const saved = useResource("/api/bookings/settings");
  const [edited, setEdited] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  if (saved.error && !saved.data) return <ErrorAlert error={saved.error} />;
  if (!saved.data) return <LoadingRows rows={5} />;
  const draft = edited ?? toDraft(saved.data.settings);

  const change = (values) => setEdited({ ...draft, ...values });
  const place = (name) => (event) => change({ location: { ...draft.location, [name]: event.target.value } });
  const changeService = (index, next) =>
    change({ services: draft.services.map((service, at) => (at === index ? next : service)) });

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { settings } = await api.patch("/api/bookings/settings", toPayload(draft));
      setEdited(toDraft(settings));
      toast.success("Saved. The AI uses it from the next reply.");
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <AdminOnlyNote isAdmin={isAdmin} />
      <AdminOnly isAdmin={isAdmin} className="space-y-5">
        <SectionCard title="How bookings work">
          <div className="space-y-4">
            <Toggle
              id="bookings-on"
              label="Let the AI take bookings"
              hint="The AI also needs the booking tools switched on under AI agents."
              checked={draft.enabled}
              onChange={(enabled) => change({ enabled })}
            />
            <Toggle
              id="bookings-auto"
              label="Confirm automatically"
              hint="Off means each booking waits here until someone on your team confirms it."
              checked={draft.autoConfirm}
              onChange={(autoConfirm) => change({ autoConfirm })}
            />
            <div className="grid gap-4 sm:grid-cols-3">
              <Field id="check-in" label="Check-in from" type="time" required value={draft.checkIn} onChange={(event) => change({ checkIn: event.target.value })} />
              <Field id="check-out" label="Check-out by" type="time" required value={draft.checkOut} onChange={(event) => change({ checkOut: event.target.value })} />
              <Field id="currency" label="Currency" minLength={3} maxLength={3} required value={draft.currency} onChange={(event) => change({ currency: event.target.value.toUpperCase() })} />
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="What can be booked"
          action={
            <Button type="button" variant="outline" onClick={() => change({ services: [...draft.services, NEW_SERVICE] })}>
              <Plus />
              Add
            </Button>
          }
        >
          {draft.services.length ? (
            <div className="divide-y">
              {draft.services.map((service, index) => (
                <Service
                  key={service.key ?? `new-${index}`}
                  index={index}
                  service={service}
                  onChange={(next) => changeService(index, next)}
                  onRemove={() => change({ services: draft.services.filter((_, at) => at !== index) })}
                />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Add a room, a table, a tour or anything else customers reserve.</p>
          )}
        </SectionCard>

        <SectionCard title="Location" description="The AI sends this as a map pin when someone asks where you are.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="place-name" label="Name" maxLength={200} value={draft.location.name} onChange={place("name")} />
            <Field id="place-address" label="Address" maxLength={300} value={draft.location.address} onChange={place("address")} />
            <Field id="place-lat" label="Latitude" inputMode="decimal" value={draft.location.latitude} onChange={place("latitude")} />
            <Field
              id="place-lng"
              label="Longitude"
              inputMode="decimal"
              hint="In Google Maps, right-click your place to copy both numbers."
              value={draft.location.longitude}
              onChange={place("longitude")}
            />
          </div>
        </SectionCard>

        <SectionCard title="WhatsApp extras">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="form-id"
              label="Booking form ID (optional)"
              hint="From WhatsApp, Forms. Meta sends forms only for verified businesses; without one the AI asks in the chat."
              value={draft.formId}
              onChange={(event) => change({ formId: event.target.value })}
            />
            <Field
              id="reminder"
              label="Reminder template (optional)"
              hint="An approved template with no blanks to fill, sent 24 hours before. Without one, no reminder is sent."
              value={draft.reminderTemplate}
              onChange={(event) => change({ reminderTemplate: event.target.value })}
            />
            <Field
              id="reminder-language"
              label="Reminder template language"
              hint="Exactly as Meta shows it, such as en or en_US."
              maxLength={16}
              value={draft.reminderLanguage}
              onChange={(event) => change({ reminderLanguage: event.target.value })}
            />
          </div>
        </SectionCard>

        <ErrorAlert error={error} />
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !edited}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Save
          </Button>
        </div>
      </AdminOnly>
    </form>
  );
}
