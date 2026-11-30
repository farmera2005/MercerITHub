import type { Metadata } from "next";
import { FavoritesList } from "@/features/docs/components/favorites-list";
import { listFavorites } from "@/features/docs/service/personal";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Favorites" };

export default async function FavoritesPage() {
  const actor = await requireActor();
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <h1 className="text-2xl font-semibold">Favorites</h1>
      <FavoritesList favorites={await listFavorites(actor)} />
    </main>
  );
}
