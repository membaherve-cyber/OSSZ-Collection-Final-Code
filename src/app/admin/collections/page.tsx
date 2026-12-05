import Image from "next/image";
import { db } from "@/db";
import { collections } from "@/db/schema";
import { saveCollectionAction } from "@/lib/admin-actions";
import { ActionForm } from "@/components/action-form";
import { MediaUploadField } from "@/components/admin/media-upload-field";
import { guardPage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function AdminCollections() {
  await guardPage("catalogue");
  const rows = await db.select().from(collections);

  return (
    <div>
      <h1 className="display text-3xl">Collections</h1>
      <p className="mt-2 text-sm text-ink-soft">
        Group pieces into a season or a theme. Upload cover images and optional videos directly to ImageKit.
      </p>

      <details className="card mt-6 p-6">
        <summary className="cursor-pointer text-sm font-medium">+ New collection</summary>
        <ActionForm action={saveCollectionAction} submitLabel="Create collection" className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="name">Name</label>
            <input id="name" name="name" required className="field" />
          </div>
          <div>
            <label className="label" htmlFor="season">Season label</label>
            <input id="season" name="season" className="field" placeholder="Season 05" />
          </div>
          <div className="sm:col-span-2">
            <MediaUploadField
              name="coverImage"
              folder="collections"
              mode="image"
              label="Cover image"
              hint="Uploaded directly to ImageKit (/ossz/collections/). JPEG, PNG, or WebP up to 15 MB."
            />
          </div>
          <div className="sm:col-span-2">
            <MediaUploadField
              name="videoUrl"
              folder="collections"
              mode="video"
              allowSocialVideo
              label="Collection campaign video (optional)"
              hint="Upload an MP4/WebM/MOV video via ImageKit or paste a YouTube, Facebook, Instagram, or TikTok link."
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="description">Description</label>
            <textarea id="description" name="description" rows={2} className="field" />
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPublished" defaultChecked /> Visible</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isFeatured" /> Featured</label>
        </ActionForm>
      </details>

      <div className="mt-8 space-y-4">
        {rows.map((collection) => (
          <details key={collection.id} className="card p-5">
            <summary className="flex cursor-pointer items-center gap-4 text-sm font-medium">
              <span className="relative h-12 w-12 shrink-0 overflow-hidden bg-accent-soft">
                {collection.coverImage ? (
                  <Image src={collection.coverImage} alt="" fill sizes="48px" quality={65} className="object-cover object-top" />
                ) : null}
              </span>
              <span>
                {collection.name}
                <span className="block text-xs text-muted">
                  /{collection.slug} · {collection.isPublished ? "live" : "hidden"}
                  {collection.videoUrl ? " · includes video" : ""}
                </span>
              </span>
            </summary>
            <ActionForm action={saveCollectionAction} submitLabel="Save" className="mt-4 grid gap-4 sm:grid-cols-2">
              <input type="hidden" name="id" value={collection.id} />
              <input type="hidden" name="slug" value={collection.slug} />
              <div>
                <label className="label" htmlFor={`n${collection.id}`}>Name</label>
                <input id={`n${collection.id}`} name="name" defaultValue={collection.name} className="field" />
              </div>
              <div>
                <label className="label" htmlFor={`s${collection.id}`}>Season</label>
                <input id={`s${collection.id}`} name="season" defaultValue={collection.season} className="field" />
              </div>
              <div className="sm:col-span-2">
                <MediaUploadField
                  name="coverImage"
                  folder="collections"
                  mode="image"
                  defaultValue={collection.coverImage}
                  label="Cover image"
                  hint="Replace or remove the cover photo. Previous ImageKit file is cleaned up only after saving."
                />
              </div>
              <div className="sm:col-span-2">
                <MediaUploadField
                  name="videoUrl"
                  folder="collections"
                  mode="video"
                  allowSocialVideo
                  defaultValue={collection.videoUrl}
                  label="Collection campaign video (optional)"
                  hint="Upload a short video via ImageKit or link YouTube, Facebook, Instagram, or TikTok."
                />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor={`d${collection.id}`}>Description</label>
                <textarea id={`d${collection.id}`} name="description" rows={2} defaultValue={collection.description} className="field" />
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPublished" defaultChecked={collection.isPublished} /> Visible</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isFeatured" defaultChecked={collection.isFeatured} /> Featured</label>
            </ActionForm>
          </details>
        ))}
      </div>
    </div>
  );
}
