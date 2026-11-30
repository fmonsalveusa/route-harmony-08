import { useEffect, useState } from 'react';
import { FileSignature, ChevronRight, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { openUrl } from '@/lib/openUrl';
import { CARD } from '@/components/driver-app/driverUi';
import { toast } from 'sonner';

interface Doc { key: string; label: string; url: string }

async function fetchMine(): Promise<Doc[]> {
  const { data, error } = await supabase.functions.invoke('driver-docs-send', { body: { action: 'mine' } });
  if (error || data?.error) throw new Error(data?.error || error?.message || 'Error');
  return (data?.docs ?? []) as Doc[];
}

/** Perfil del driver: sus documentos firmados (Leasing, W9, Service Agreement) para abrir el PDF */
export function MyDocuments() {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    fetchMine().then(setDocs).catch(() => setDocs([]));
  }, []);

  // El enlace dura 1 hora: se pide uno nuevo al tocar el documento
  const open = async (key: string) => {
    setOpening(key);
    try {
      const fresh = await fetchMine();
      const doc = fresh.find(d => d.key === key);
      if (!doc) throw new Error('Document not found');
      await openUrl(doc.url);
    } catch (e: any) {
      toast.error("Couldn't open the document", { description: e?.message });
    } finally {
      setOpening(null);
    }
  };

  if (docs === null || docs.length === 0) return null;

  return (
    <div>
      <h2 className="text-sm font-medium text-[#444746] px-1 mb-2">My documents</h2>
      <div className={`${CARD} divide-y divide-[#f0f4f9]`}>
        {docs.map(d => (
          <button
            key={d.key}
            type="button"
            onClick={() => open(d.key)}
            disabled={opening !== null}
            className="w-full flex items-center gap-4 px-4 py-3 text-left active:bg-[#f0f4f9]"
          >
            <span className="h-9 w-9 shrink-0 rounded-full bg-[#d3e3fd] text-[#0b57d0] flex items-center justify-center">
              <FileSignature className="h-[18px] w-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-[#1f1f1f] truncate">{d.label}</span>
              <span className="block text-xs text-[#444746]">PDF · signed</span>
            </span>
            {opening === d.key ? <Loader2 className="h-4 w-4 animate-spin text-[#444746]" /> : <ChevronRight className="h-4 w-4 text-[#444746]" />}
          </button>
        ))}
      </div>
    </div>
  );
}
