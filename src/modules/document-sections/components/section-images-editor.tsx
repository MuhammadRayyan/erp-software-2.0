"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { ArrowLeft, ArrowRight, CornerDownLeft, CornerRightUp, ImagePlus, MoreHorizontal, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/cn";
import { PHOTO_ACCEPT } from "@/lib/image-upload";
import { toast } from "@/lib/toast";
import { IMAGE_GAP_MM, IMAGE_LIMITS, IMAGE_PAGE_MM, documentImagesPath, imageRows, type ImageSize, type SectionImage } from "../section-images";

const SIZES: { value: ImageSize; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];
/** Under each picture there is room for a letter. */
const SHORT_SIZES = SIZES.map(({ value, label }) => ({ value, title: label, label: <><span aria-hidden="true">{label[0]}</span><span className="sr-only">{label}</span></> }));

/** The pictures are shown as on an A4 page with ordinary margins. */
const percent = (mm: number) => `${(mm / IMAGE_PAGE_MM) * 100}%`;

/** A picture being dragged, from whichever section it is in. */
export type ImagePlace = { sectionId: string; imageId: string };
const DRAGGED_IMAGE = "application/x-section-image";
const holdsImage = (event: React.DragEvent) => event.dataTransfer.types.includes(DRAGGED_IMAGE);
/** Between which pictures the pointer is: beside the nearest one, on the side it is on. */
function spotOf(event: React.DragEvent) {
  let nearest = { index: 0, after: false, away: Number.POSITIVE_INFINITY };
  event.currentTarget.querySelectorAll("figure").forEach((figure, index) => {
    const { left, right, top, bottom } = figure.getBoundingClientRect();
    const away = Math.hypot(Math.max(left - event.clientX, 0, event.clientX - right), Math.max(top - event.clientY, 0, event.clientY - bottom));
    if (away < nearest.away) nearest = { index, after: event.clientX > (left + right) / 2, away };
  });
  return nearest;
}
/** Whether a drag has left the element, and not only gone on to something in it. Safari doesn't say where it goes. */
function hasLeft(event: React.DragEvent) {
  if (event.relatedTarget) return !event.currentTarget.contains(event.relatedTarget as Node);
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX <= left || event.clientX >= right || event.clientY <= top || event.clientY >= bottom;
}
const imageOf = (event: React.DragEvent) => JSON.parse(event.dataTransfer.getData(DRAGGED_IMAGE)) as ImagePlace;

const imageFiles = (transfer: DataTransfer | null) => Array.from(transfer?.files ?? []).filter((file) => file.type.startsWith("image/") || /\.(jpe?g|png|webp|hei[cf])$/i.test(file.name));
const holdsFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");

/** The file chooser behind an "add images" button. */
function ImageChooser({ chooser, label, onFiles }: { chooser: React.RefObject<HTMLInputElement | null>; label: string; onFiles: (files: File[]) => void }) {
  return (
    <input ref={chooser} type="file" accept={PHOTO_ACCEPT} multiple hidden aria-label={label} onChange={(event) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length) onFiles(files);
    }} />
  );
}

/**
 * The pictures of a section, in the rows they print in: under each one its
 * name and size, in the order they are dragged into (or moved to from the menu).
 */
export function SectionImages({ sectionId, images, waiting, only, className, chooser, onFiles, onImages, onPlace }: {
  sectionId: string;
  images: readonly SectionImage[];
  /** Pictures on their way in. */
  waiting: number;
  /** The section is for pictures only: its "Add images" stays when it has none. */
  only: boolean;
  className?: string;
  /** Opened by the button in the text's toolbar too. */
  chooser: React.RefObject<HTMLInputElement | null>;
  onFiles: (files: File[]) => void;
  onImages: (update: (images: SectionImage[]) => SectionImage[]) => void;
  /** Puts a picture before the one at `index`. */
  onPlace: (from: ImagePlace, index: number) => void;
}) {
  const { businessId } = useParams<{ businessId: string }>();
  const fading = React.useRef(0);
  /** Where the dragged picture would stand: before the picture at this index, or after it. */
  const [spot, setSpot] = React.useState<{ index: number; after: boolean } | null>(null);
  const change = (id: string, values: Partial<SectionImage>) => onImages((now) => now.map((image) => (image.id === id ? { ...image, ...values } : image)));
  const sizes = new Set(images.map((image) => image.size));

  return (
    <>
      <ImageChooser chooser={chooser} label="Choose images" onFiles={onFiles} />
      {images.length || waiting || only ? (
        <div
          className={cn("space-y-3", className)}
          data-section-images
          onDragOver={(event) => {
            if (!holdsImage(event) || !images.length) return;
            event.preventDefault();
            const { index, after } = spotOf(event);
            if (spot?.index !== index || spot.after !== after) setSpot({ index, after });
          }}
          onDragLeave={(event) => {
            if (hasLeft(event)) setSpot(null);
          }}
          onDrop={(event) => {
            if (!holdsImage(event)) return;
            event.preventDefault();
            const { index, after } = spotOf(event);
            onPlace(imageOf(event), index + Number(after));
            setSpot(null);
          }}
        >
          {images.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
              All images
              <SegmentedControl ariaLabel="Size of all images" options={SIZES} value={sizes.size === 1 ? images[0].size : null} onValueChange={(size) => onImages((now) => now.map((image) => ({ ...image, size })))} />
            </div>
          ) : null}
          {/* One box and not one for each row, with the breaks named after what follows them: a picture that changes rows keeps the keyboard. */}
          <div className="flex max-w-md flex-wrap items-start" style={{ columnGap: percent(IMAGE_GAP_MM) }}>
            {imageRows(images).flatMap((row, rowIndex) => [
              rowIndex ? <div key={`row-${row.images[0].image.id}`} className="h-4 w-full" /> : null,
              ...row.images.map(({ image, index, width, fill }) => {
                const label = image.name || `image ${index + 1}`;
                return (
                  <figure
                    key={image.id}
                    data-image={image.id}
                    className="relative min-w-0 space-y-1.5 data-dragged:opacity-50"
                    style={{ width: `calc(${percent(width)} - 0.1px)` }}
                  >
                    {spot?.index === index ? <div aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 z-10 w-0.5 rounded-full bg-primary", spot.after ? "-right-1.5" : "-left-1.5")} /> : null}
                    <div
                      draggable
                      className="cursor-grab"
                      style={{ width: `min(${fill * 100}%, ${image.width}px)` }}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData(DRAGGED_IMAGE, JSON.stringify({ sectionId, imageId: image.id } satisfies ImagePlace));
                        // Faded once the browser has its picture of what is dragged. On the element and not in state: dropped in another section it is drawn anew there, and hears nothing of the end.
                        const figure = event.currentTarget.closest("figure");
                        fading.current = requestAnimationFrame(() => figure?.setAttribute("data-dragged", ""));
                      }}
                      onDragEnd={(event) => {
                        cancelAnimationFrame(fading.current);
                        event.currentTarget.closest("figure")?.removeAttribute("data-dragged");
                        setSpot(null);
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- a stored file behind the login, already the size it is shown at */}
                      <img src={documentImagesPath(businessId) + image.id} alt={label} width={image.width} height={image.height} loading="lazy" draggable={false} className="h-auto w-full rounded border border-border bg-white" />
                    </div>
                    <figcaption className="space-y-1.5">
                      <Input aria-label={`Name of image ${index + 1}`} dir="auto" value={image.name} maxLength={IMAGE_LIMITS.name} onChange={(event) => change(image.id, { name: event.target.value })} className="h-7 px-2 text-xs" />
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <SegmentedControl ariaLabel={`Size of ${label}`} options={SHORT_SIZES} value={image.size} onValueChange={(size) => change(image.id, { size })} className="shrink-0 gap-0 p-0.5" itemClassName="min-w-5 px-1 py-0.5 sm:min-w-6 sm:px-1.5" />
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button" aria-label={`Options for ${label}`} className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                              <MoreHorizontal className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem disabled={index === 0} onSelect={() => onPlace({ sectionId, imageId: image.id }, index - 1)}><ArrowLeft className="size-4" /> Move back</DropdownMenuItem>
                            <DropdownMenuItem disabled={index === images.length - 1} onSelect={() => onPlace({ sectionId, imageId: image.id }, index + 2)}><ArrowRight className="size-4" /> Move on</DropdownMenuItem>
                            <DropdownMenuItem disabled={index === 0} onSelect={() => change(image.id, { newRow: image.newRow ? undefined : true })}>
                              {image.newRow ? <><CornerRightUp className="size-4" /> Beside the one before</> : <><CornerDownLeft className="size-4" /> Start a new row</>}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => onImages((now) => now.filter((entry) => entry.id !== image.id))} className="text-danger focus:text-danger"><Trash2 className="size-4" /> Remove</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </figcaption>
                  </figure>
                );
              }),
            ])}
          </div>
          <button
            type="button"
            onClick={() => chooser.current?.click()}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border-strong py-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ImagePlus className="size-4" /> {waiting ? `Adding ${waiting} ${waiting === 1 ? "image" : "images"}…` : "Add images"}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Whether a paste is text (Word and Excel put a picture of it beside it). A picture copied from a web page comes with its bare <img> tag. */
function isTextPaste(data: DataTransfer) {
  if (data.types.includes("text/plain") || data.types.includes("text/rtf")) return true;
  const html = data.getData("text/html");
  return Boolean(html) && Boolean(new DOMParser().parseFromString(html, "text/html").body.textContent?.trim());
}

/** Lets files, and pictures of other sections, be dropped anywhere on a section, and files be pasted; pasted text stays text. */
export function useImageDrop(onFiles: (files: File[]) => void, onImage: (from: ImagePlace) => void) {
  const [over, setOver] = React.useState(false);
  return {
    over,
    props: {
      onDragOver: (event: React.DragEvent) => {
        if (!holdsFiles(event) && !holdsImage(event)) return;
        event.preventDefault();
        setOver(holdsFiles(event));
      },
      onDragLeave: (event: React.DragEvent) => {
        if (hasLeft(event)) setOver(false);
      },
      // Before the text editor, which would swallow it.
      onDropCapture: (event: React.DragEvent) => {
        setOver(false);
        const image = holdsImage(event);
        // Among the pictures it goes where the line is (SectionImages).
        if (!(image ? !(event.target as Element).closest("[data-section-images]") : holdsFiles(event))) return;
        event.preventDefault();
        event.stopPropagation();
        if (image) return onImage(imageOf(event));
        const files = imageFiles(event.dataTransfer);
        if (files.length) onFiles(files);
        else toast.error("Only images can be dropped here.");
      },
      onPasteCapture: (event: React.ClipboardEvent) => {
        const files = imageFiles(event.clipboardData);
        if (!files.length || isTextPaste(event.clipboardData)) return;
        event.preventDefault();
        event.stopPropagation();
        onFiles(files);
      },
    },
  };
}

/** The quiet "Add image section" link under the line items: chooses the files, then adds a section with them. */
export function AddImagesButton({ className, onFiles }: { className: string; onFiles: (files: File[]) => void }) {
  const chooser = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <ImageChooser chooser={chooser} label="Choose images for a new section" onFiles={onFiles} />
      <button type="button" onClick={() => chooser.current?.click()} className={className}>
        <ImagePlus className="size-4" /> Add image section
      </button>
    </>
  );
}
