import { formatLocaleDate } from "@originator-profile/core";
import {
  AudioCA,
  DocumentCA,
  ImageCA,
  VideoCA,
} from "@originator-profile/model";
import { twMerge } from "tailwind-merge";
import { _ } from "../utils";
import Table from "./Table";
import TableRow from "./TableRow";

type Props = {
  className?: string;
  mediaObject: ImageCA | VideoCA | AudioCA | DocumentCA;
};

function MediaObjectTable({ className, mediaObject }: Props) {
  const subject = mediaObject.credentialSubject;
  return (
    <Table
      className={twMerge(
        "[&_tbody]:divide-y [&_tr]:h-7 [&_th]:w-20",
        className,
      )}
    >
      {subject.dateCreated && (
        <TableRow
          header={_("MediaObjectTable_DateCreated")}
          data={formatLocaleDate(new Date(subject.dateCreated))}
        />
      )}
      {subject.dateModified && (
        <TableRow
          header={_("MediaObjectTable_DateModified")}
          data={formatLocaleDate(new Date(subject.dateModified))}
        />
      )}
      {subject.creator && (
        <TableRow
          header={_("MediaObjectTable_Creator")}
          data={subject.creator.join(", ")}
        />
      )}
      {subject.encodingFormat && (
        <TableRow
          header={_("MediaObjectTable_EncodingFormat")}
          data={subject.encodingFormat}
        />
      )}
      {subject.genre && (
        <TableRow header={_("MediaObjectTable_Genre")} data={subject.genre} />
      )}
    </Table>
  );
}

export default MediaObjectTable;
