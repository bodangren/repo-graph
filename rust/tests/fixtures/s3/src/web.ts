import express, { Router } from "express";
import app from "express";
import { default as server } from "express";

export function plain(): void {
  express();
}

export function renamed(): void {
  app();
}

export function asDefault(): void {
  server();
}

export function memberOfDefault(): void {
  express.Router();
}

export function namedRouter(): void {
  Router();
}

export function deepMember(): void {
  express.json.parser();
}
