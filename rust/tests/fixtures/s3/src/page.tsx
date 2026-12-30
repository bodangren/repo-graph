import { Button } from "ui-kit";
import * as Ui from "ui-kit";
import { useRouter } from "next/navigation";
import { useQuery, useMutation } from "convex/react";
import { api } from "backend-sdk";
import { Card } from "./card";
import { useLocal } from "./hooks";

export function Page() {
  useRouter();
  useLocal();
  useMissing();
  useQuery(api.tasks.list);
  useMutation(absent.tasks.add);
  return (
    <div>
      <Card />
      <Button />
      <Ui.Panel />
      <Ghost />
    </div>
  );
}

export function Shadowed({ Card, Button }: any) {
  return (
    <div>
      <Card />
      <Button />
    </div>
  );
}
