// POST /api/ingest: a PDF comes in, a session id and the public half of the map go out.
// The rubric and everything else the grader uses stay in server memory.

import { MAX_PDF_BYTES } from "@/lib/constants";
import { ProberError } from "@/lib/server/errors";
import { ingestPdf } from "@/lib/server/ingest";
import { errorResponse } from "@/lib/server/respond";

const MB = 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
  try {
    const declared = Number(request.headers.get("content-length") ?? 0);
    // The multipart envelope adds a little to the file size; reject clear oversizes before reading the body.
    if (declared > MAX_PDF_BYTES + MB) {
      throw new ProberError(
        "too_large",
        `This PDF is ${(declared / MB).toFixed(1)} MB. The limit is ${MAX_PDF_BYTES / MB} MB.`,
        413,
      );
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new ProberError("bad_upload", "The upload could not be read. Choose the PDF again.", 400);
    }
    const file = form.get("file");
    if (!(file instanceof File)) throw new ProberError("no_file", "No PDF was uploaded.", 400);

    const hint = Number(form.get("pages"));
    const pageHint = Number.isInteger(hint) && hint > 0 ? hint : null;
    const bytes = new Uint8Array(await file.arrayBuffer());

    return Response.json(await ingestPdf(bytes, pageHint));
  } catch (err) {
    return errorResponse(err);
  }
}
