import { PropertyTour } from "@/components/tour/property-tour";

export const metadata = { title: "Recorrido y mejoras · Control Propiedades" };

export default async function PropertyTourPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PropertyTour id={id} />;
}
