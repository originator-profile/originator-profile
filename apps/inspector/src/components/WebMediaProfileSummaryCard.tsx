import { WebMediaProfile } from "@originator-profile/model";
import { Link, LinkProps } from "react-router";
import { twMerge } from "tailwind-merge";
import WebMediaProfileSummary from "./WebMediaProfileSummary";

type Props = {
  className?: string;
  to: LinkProps["to"];
  wmp: WebMediaProfile;
  /** 表示する組織名 */
  name: string;
};

function WebMediaProfileSummaryCard({ className, to, wmp, name }: Props) {
  return (
    <Link
      className={twMerge(
        "jumpu-card block border-gray-200 p-4 gap-2",
        className,
      )}
      to={to}
    >
      <WebMediaProfileSummary wmp={wmp} name={name} />
    </Link>
  );
}

export default WebMediaProfileSummaryCard;
