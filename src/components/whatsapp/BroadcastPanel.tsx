import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Send, Loader2, Search, Paperclip, X, Image as ImageIcon, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { supabase } from '@/integrations/supabase/client';
import { compressImage } from '@/lib/imageCompression';
import { BROADCAST_KEYS, BROADCAST_VARIABLES, fetchBroadcastVars, usedVariables, type BroadcastVars } from '@/lib/broadcastVars';
import { renderTemplate } from '../../../supabase/functions/_shared/templateDefaults';
import { toast } from 'sonner';
import type { WhatsAppGroup } from '@/components/WhatsAppGroupSelect';

const MAX_FILE_MB = 15;

interface AssignedGroup { id: string; name: string; type: string; person?: string; gpsMissing?: boolean }

/** Mensaje escrito a mano, a los grupos que elijas */
export function BroadcastPanel({ groups, assigned }: { groups: WhatsAppGroup[] | null; assigned: AssignedGroup[] }) {
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const { data: varsByGroup, refetch: refetchVars } = useQuery({ queryKey: ['broadcast-vars'], queryFn: fetchBroadcastVars });

  // Por defecto solo los grupos asignados en la pestaña Grupos (activos)
  const list = useMemo<AssignedGroup[]>(() => {
    if (!showAll) return assigned;
    return (groups ?? []).map(g => ({
      id: g.id,
      name: g.name,
      type: assigned.find(a => a.id === g.id)?.type ?? '',
      person: assigned.find(a => a.id === g.id)?.person,
      gpsMissing: assigned.find(a => a.id === g.id)?.gpsMissing,
    }));
  }, [showAll, assigned, groups]);

  const visible = useMemo(
    () => list.filter(g => !search || g.name.toLowerCase().includes(search.toLowerCase())),
    [list, search],
  );

  const used = useMemo(() => usedVariables(message), [message]);
  const unknownVars = used.filter(k => !BROADCAST_KEYS.has(k));
  const missingIn = (g: AssignedGroup, data?: Map<string, BroadcastVars>) =>
    used.filter(k => BROADCAST_KEYS.has(k) && !data?.get(g.id)?.[k]);
  const chosenGroups = list.filter(g => selected.has(g.id));
  // Grupos elegidos a los que les falta algún dato del mensaje
  const incomplete = varsByGroup
    ? chosenGroups.map(g => ({ g, missing: missingIn(g, varsByGroup) })).filter(x => x.missing.length > 0)
    : [];
  const sample = chosenGroups.find(g => !incomplete.some(x => x.g.id === g.id)) ?? chosenGroups[0]
    ?? list.find(g => varsByGroup && missingIn(g, varsByGroup).length === 0);

  const insertVariable = (key: string) => {
    const token = `{${key}}`;
    const el = textRef.current;
    const start = el?.selectionStart ?? message.length;
    const end = el?.selectionEnd ?? message.length;
    setMessage(message.slice(0, start) + token + message.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const removeIncomplete = () => setSelected(prev => {
    const next = new Set(prev);
    incomplete.forEach(x => next.delete(x.g.id));
    return next;
  });

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const selectVisible = (on: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      visible.forEach(g => (on ? next.add(g.id) : next.delete(g.id)));
      return next;
    });
  };

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      toast.error(`El archivo pasa de ${MAX_FILE_MB} MB`);
      return;
    }
    setFile(f);
    setPreview(f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  };

  const clearFile = () => {
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const send = async () => {
    const chosen = list.filter(g => selected.has(g.id));
    if (chosen.length === 0) { toast.error('Elige al menos un grupo'); return; }
    if (!message.trim() && !file) { toast.error('Escribe un mensaje o adjunta un archivo'); return; }
    if (unknownVars.length > 0) { toast.error(`Esta variable no existe: ${unknownVars.map(k => `{${k}}`).join(', ')}`); return; }
    // Datos frescos: la carga pudo cambiar con la página abierta
    let data: Map<string, BroadcastVars> | undefined;
    if (used.length > 0) {
      const res = await refetchVars();
      data = res.error ? undefined : res.data;
      if (!data) { toast.error('No se pudieron cargar los datos de las variables'); return; }
      const bad = chosen.filter(g => missingIn(g, data).length > 0);
      if (bad.length > 0) {
        toast.error(`A ${bad.length} grupo(s) les falta un dato del mensaje`, { description: bad.slice(0, 5).map(g => g.name).join(', ') });
        return;
      }
    }
    const withFile = file ? ` con ${file.type.startsWith('image/') ? 'la imagen' : 'el archivo'} adjunto` : '';
    if (!window.confirm(`Se enviará el mensaje${withFile} a ${chosen.length} grupo(s). ¿Continuar?`)) return;

    setSending(true);
    try {
      let mediaUrl: string | undefined;
      let mediaType: 'image' | 'document' | undefined;

      if (file) {
        const isImage = file.type.startsWith('image/');
        const body = isImage ? await compressImage(file, { maxDimension: 1600, quality: 0.85 }) : file;
        const ext = isImage ? 'jpg' : (file.name.split('.').pop() || 'bin');
        const path = `broadcast/${Date.now()}_${file.name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.[^.]+$/, '')}.${ext}`;
        const { error: upErr } = await supabase.storage.from('driver-documents')
          .upload(path, body, isImage ? { contentType: 'image/jpeg' } : undefined);
        if (upErr) throw upErr;
        const { data: signed } = await supabase.storage.from('driver-documents').createSignedUrl(path, 7200);
        if (!signed?.signedUrl) throw new Error('No se pudo preparar el archivo');
        mediaUrl = signed.signedUrl;
        mediaType = isImage ? 'image' : 'document';
      }

      const { data: result, error } = await supabase.functions.invoke('whatsapp-groups', {
        body: {
          action: 'broadcast',
          group_ids: chosen.map(g => ({ id: g.id, name: g.name, person: g.person, vars: data?.get(g.id) })),
          message,
          media_url: mediaUrl,
          media_type: mediaType,
          filename: file?.name,
        },
      });
      if (error || result?.error) throw new Error(result?.error || error?.message);

      const failed = (result.failed ?? []) as { name?: string; error: string }[];
      if (failed.length === 0) {
        toast.success(`Enviado a ${result.sent} grupo(s)`);
        setMessage('');
        setSelected(new Set());
        clearFile();
      } else {
        toast.warning(`Enviado a ${result.sent}, falló en ${failed.length}`, {
          description: failed.slice(0, 3).map(f => f.name || f.error).join(', '),
        });
      }
    } catch (e: any) {
      toast.error(`No se pudo enviar: ${e.message}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Textarea
          ref={textRef}
          value={message}
          onChange={e => setMessage(e.target.value)}
          placeholder="Escribe aquí el mensaje que quieres enviar a los grupos..."
          className="min-h-28 text-sm"
        />

        <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
          <p className="text-[11px] text-muted-foreground">
            Haz clic en una variable para ponerla donde está el cursor. Cada grupo recibe sus propios datos.
          </p>
          {BROADCAST_VARIABLES.map(s => (
            <div key={s.section} className="flex flex-wrap items-center gap-1.5">
              <span className="w-24 text-[11px] font-medium text-muted-foreground">{s.section}</span>
              {s.items.map(v => (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => insertVariable(v.key)}
                  title={`${v.description} · {${v.key}}`}
                  className="px-2 py-0.5 rounded-full border bg-background text-[11px] text-primary hover:bg-primary/10"
                >
                  {v.label}
                </button>
              ))}
            </div>
          ))}
        </div>

        {unknownVars.length > 0 && (
          <p className="text-[11px] text-red-600">Esta variable no existe: {unknownVars.map(k => `{${k}}`).join(', ')}</p>
        )}

        {incomplete.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium">A {incomplete.length} grupo(s) les falta un dato del mensaje:</p>
              <button type="button" onClick={removeIncomplete} className="underline flex-shrink-0">Quitarlos de la selección</button>
            </div>
            <ul className="mt-1 max-h-24 overflow-y-auto">
              {incomplete.map(x => (
                <li key={x.g.id}>{x.g.name}: {x.missing.map(k => BROADCAST_KEYS.get(k)).join(', ')}</li>
              ))}
            </ul>
          </div>
        )}

        {used.length > 0 && sample && varsByGroup && (
          <div className="rounded-md bg-[#dcf8c6] dark:bg-green-950/40 px-3 py-2 text-sm whitespace-pre-wrap text-foreground">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">Vista previa · {sample.name}</p>
            {renderTemplate(message, Object.fromEntries(
              Object.entries(varsByGroup.get(sample.id) ?? {}).map(([k, v]) => [k, v || null]),
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => fileRef.current?.click()} disabled={sending}>
            <Paperclip className="h-3.5 w-3.5" /> {file ? 'Cambiar archivo' : 'Adjuntar imagen o archivo'}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx"
            className="hidden"
            onChange={e => pickFile(e.target.files?.[0])}
          />
          {file && (
            <div className="flex items-center gap-2 rounded-md border px-2 py-1">
              {preview
                ? <img src={preview} alt={file.name} className="h-8 w-8 rounded object-cover" />
                : <FileText className="h-4 w-4 text-muted-foreground" />}
              <span className="text-xs max-w-48 truncate">{file.name}</span>
              <button type="button" onClick={clearFile} className="text-muted-foreground hover:text-destructive">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            {file?.type.startsWith('image/')
              ? <><ImageIcon className="inline h-3 w-3 mr-0.5" /> La imagen va con el mensaje como pie de foto.</>
              : `Máximo ${MAX_FILE_MB} MB.`}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar grupo..." className="h-8 w-52 pl-8 text-xs" />
          </div>
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => selectVisible(true)}>
            Seleccionar {search ? 'los visibles' : 'todos'}
          </Button>
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelected(new Set())}>
            Quitar selección
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            title="Drivers que no tienen el permiso de ubicación 'todo el tiempo'"
            onClick={() => setSelected(new Set(list.filter(g => g.gpsMissing).map(g => g.id)))}
          >
            Solo sin permiso GPS ({list.filter(g => g.gpsMissing).length})
          </Button>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
            <Checkbox checked={showAll} onCheckedChange={v => setShowAll(!!v)} /> Mostrar todos los grupos del número
          </label>
          <span className="text-xs text-muted-foreground ml-auto">{selected.size} grupo(s) seleccionado(s)</span>
        </div>

        <div className="rounded-lg border divide-y max-h-72 overflow-y-auto">
          {showAll && groups === null && <p className="text-sm text-muted-foreground text-center py-8">Cargando grupos...</p>}
          {visible.length === 0 && (!showAll || groups !== null) && (
            <p className="text-sm text-muted-foreground text-center py-8">
              {search ? 'Sin resultados' : 'No hay grupos asignados en la pestaña Grupos'}
            </p>
          )}
          {visible.map(g => (
            <label key={g.id} className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/40">
              <Checkbox checked={selected.has(g.id)} onCheckedChange={() => toggle(g.id)} />
              <span className="text-sm truncate flex-1">{g.name}</span>
              {g.gpsMissing && <span className="text-[10px] text-amber-600 flex-shrink-0" title="Sin permiso de ubicación todo el tiempo">GPS</span>}
              {g.type && <span className="text-[10px] text-muted-foreground flex-shrink-0">{g.type}</span>}
            </label>
          ))}
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={send} disabled={sending || selected.size === 0} className="gap-1.5">
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {sending ? 'Enviando...' : `Enviar a ${selected.size || ''} grupo(s)`}
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Los envíos salen de a uno, con segundo y medio de diferencia, para que WhatsApp no lo tome como spam.
        Cada envío queda registrado en la pestaña Historial.
      </p>
    </div>
  );
}
