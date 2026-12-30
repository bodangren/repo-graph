import * as React from "react";

export interface Clickable {
  click(): void;
}

export interface Hoverable extends Clickable {}

export class Base {}

export class Button extends Base implements Clickable {
  click(): void {}
}

export class Panel extends React.Component implements Absent {}
