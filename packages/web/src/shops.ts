import assistant from './look/pictures/assistant.jpg';
import jellyfin from './look/pictures/jellyfin.jpg';
import library from './look/pictures/library.jpg';
import notes from './look/pictures/notes.jpg';
import vault from './look/pictures/vault.jpg';

// Which trade each app is on the street: the trade gives it its colors and the round sign over the pavement.
const TRADE: Record<string, string> = {
  nomad_kiwix_server: 'books', nomad_ollama: 'gadgets', nomad_jellyfin: 'records', nomad_flatnotes: 'gallery', nomad_vaultwarden: 'hardware', nomad_agent_factory: 'arcade', nomad_calibreweb: 'books', nomad_cyberchef: 'chemist',
  nomad_excalidraw: 'gallery', nomad_filebrowser: 'clothes', nomad_homebox: 'grocer', nomad_it_tools: 'hardware', nomad_kolibri_2: 'toys', nomad_meshcore_web: 'bikes', nomad_meshtastic_web: 'gadgets', nomad_qdrant: 'gym', nomad_stirling_pdf: 'barber', nomad_translate: 'cafe',
};
export const tradeOf = (id: string) => TRADE[id] ?? 'atelier';
// Apps whose shop has been photographed in the city. The others get their front drawn from the trade's colors.
const PHOTO: Record<string, string> = { nomad_kiwix_server: library, nomad_ollama: assistant, nomad_jellyfin: jellyfin, nomad_flatnotes: notes, nomad_vaultwarden: vault };
export const photoOf = (id: string): string | null => PHOTO[id] ?? null;
