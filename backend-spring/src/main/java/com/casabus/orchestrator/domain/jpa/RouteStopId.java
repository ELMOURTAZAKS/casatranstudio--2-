package com.casabus.orchestrator.domain.jpa;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code route_stops}: (routeId, direction, stopSequence). */
public class RouteStopId implements Serializable {

    private String routeId;
    private String direction;
    private Integer stopSequence;

    public RouteStopId() {
    }

    public RouteStopId(String routeId, String direction, Integer stopSequence) {
        this.routeId = routeId;
        this.direction = direction;
        this.stopSequence = stopSequence;
    }

    @Override
    public boolean equals(Object other) {
        if (!(other instanceof RouteStopId that)) {
            return false;
        }
        return Objects.equals(routeId, that.routeId)
                && Objects.equals(direction, that.direction)
                && Objects.equals(stopSequence, that.stopSequence);
    }

    @Override
    public int hashCode() {
        return Objects.hash(routeId, direction, stopSequence);
    }
}
